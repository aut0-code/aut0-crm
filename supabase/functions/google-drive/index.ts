import {
  AuthMiddleware,
  PrincipalMiddleware,
  UserMiddleware,
} from "../_shared/authentication.ts";
import { corsHeaders, OptionsMiddleware } from "../_shared/cors.ts";
import { db } from "../_shared/db.ts";
import {
  getOwnDriveToken,
  getOwnGoogleAccess,
  GoogleConsentError,
  type GoogleConsentDeps,
} from "../_shared/googleConsent.ts";
import type { HumanPrincipal, Principal } from "../_shared/principal.ts";
import { findTextReasons, hasVisibleText } from "../_shared/salesPrivacy.ts";
import { createErrorResponse } from "../_shared/utils.ts";
import { sql } from "../_vendor/esm/kysely.js";
import { z } from "../_vendor/esm/zod.js";

const MAX_BODY_LENGTH = 1024;
const MAX_LINK_LENGTH = 1200;
const REQUEST_TIMEOUT_MS = 10_000;
const DRIVE_FILES_URL = "https://www.googleapis.com/drive/v3/files/";
const FILE_ID = /^[A-Za-z0-9_-]{10,200}$/;
const FILE_LINK = /^https:\/\/(docs|drive)\.google\.com\/[^\s\p{Cc}\\]+$/u;
// The extensions that crm_private.attach_crm_file removes when they fit the file type.
const FILE_EXTENSION =
  /\.(?:pdf|docx?|xlsx?|csv|pptx?|png|jpe?g|gif|tiff?|zip)$/i;

const GOOGLE_DRIVE_ERRORS = {
  invalid_input: [400, "Invalid request"],
  human_required: [403, "Only people can use Google Drive files"],
  file_unavailable: [404, "You cannot open this Google Drive file"],
  link_refused: [422, "This file has no Google Drive link"],
  company_not_found: [404, "The company was not found"],
  internal_error: [500, "The Drive request could not be processed"],
} as const satisfies Record<string, readonly [number, string]>;

type GoogleDriveErrorCode = keyof typeof GOOGLE_DRIVE_ERRORS;

class GoogleDriveError extends Error {
  readonly code: GoogleDriveErrorCode;
  readonly status: number;

  constructor(code: GoogleDriveErrorCode) {
    const [status, message] = GOOGLE_DRIVE_ERRORS[code];
    super(message);
    this.code = code;
    this.status = status;
  }
}

const toRedactedError = (error: unknown) =>
  error instanceof GoogleDriveError || error instanceof GoogleConsentError
    ? error
    : new GoogleDriveError("internal_error");

const pickerTokenSchema = z.strictObject({
  action: z.literal("picker_token"),
  account_email: z.string(),
});

const recordIdSchema = z.number().int().positive();

const attachSchema = z.strictObject({
  action: z.literal("attach"),
  account_email: z.string(),
  file_id: z.string().regex(FILE_ID),
  company_id: recordIdSchema,
  deal_id: recordIdSchema.optional(),
  contact_id: recordIdSchema.optional(),
});

const commandSchema = z.discriminatedUnion("action", [
  pickerTokenSchema,
  attachSchema,
]);

const driveFileSchema = z.object({
  id: z.string(),
  name: z.string(),
  mimeType: z.string(),
  webViewLink: z.string().optional(),
  trashed: z.boolean(),
});

type AttachCommand = z.infer<typeof attachSchema>;
type DriveFile = z.infer<typeof driveFileSchema> & { webViewLink: string };

const parseCommand = async (req: Request) => {
  const text = await req.text();
  if (text.length > MAX_BODY_LENGTH) {
    throw new GoogleDriveError("invalid_input");
  }
  try {
    return commandSchema.parse(JSON.parse(text));
  } catch {
    throw new GoogleDriveError("invalid_input");
  }
};

type GoogleDriveDeps = {
  getConsentDeps: () => GoogleConsentDeps;
  fetch: typeof fetch;
};

const requestFile = async (
  fileId: string,
  accessToken: string,
  { fetch }: GoogleDriveDeps,
): Promise<{ status: number; body: string }> => {
  const url = new URL(fileId, DRIVE_FILES_URL);
  url.search = new URLSearchParams({
    fields: Object.keys(driveFileSchema.shape).join(","),
    supportsAllDrives: "true",
  }).toString();
  try {
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    return { status: response.status, body: await response.text() };
  } catch {
    throw new GoogleConsentError("provider_error");
  }
};

const parseFile = (body: string) => {
  try {
    return driveFileSchema.parse(JSON.parse(body));
  } catch {
    throw new GoogleConsentError("provider_error");
  }
};

const readPickedFile = async (
  person: HumanPrincipal,
  { account_email, file_id }: AttachCommand,
  deps: GoogleDriveDeps,
): Promise<{ accountId: string; file: DriveFile }> => {
  const consentDeps = deps.getConsentDeps();
  const getAccess = (rejectedAccessToken?: string) =>
    getOwnGoogleAccess(person, account_email, "files", consentDeps, {
      rejectedAccessToken,
    });

  const { accountId, accessToken } = await getAccess();
  let response = await requestFile(file_id, accessToken, deps);
  if (response.status === 401) {
    const refreshed = await getAccess(accessToken);
    response = await requestFile(file_id, refreshed.accessToken, deps);
  }
  if (response.status === 403 || response.status === 404) {
    throw new GoogleDriveError("file_unavailable");
  }
  if (response.status !== 200) throw new GoogleConsentError("provider_error");

  const { webViewLink, ...file } = parseFile(response.body);
  if (file.trashed || file.id !== file_id) {
    throw new GoogleDriveError("file_unavailable");
  }
  if (
    !webViewLink ||
    webViewLink.length > MAX_LINK_LENGTH ||
    !FILE_LINK.test(webViewLink)
  ) {
    throw new GoogleDriveError("link_refused");
  }
  return { accountId, file: { ...file, webViewLink } };
};

const toStoreError = (error: unknown): Error => {
  // The Postgres driver keeps the hint of a raised error in `fields`.
  const hint = (error as { fields?: { hint?: unknown } } | null)?.fields?.hint;
  switch (hint) {
    case "crm_file_company_not_found":
      return new GoogleDriveError("company_not_found");
    case "crm_file_contact_invalid":
    case "crm_file_deal_invalid":
      return new GoogleDriveError("invalid_input");
    case "crm_file_account_forbidden":
      return new GoogleConsentError("capability_missing");
    default:
      return new GoogleDriveError("internal_error");
  }
};

// An empty name makes crm_private.attach_crm_file store the file type. That function
// also refuses an extension that does not fit the type, so this check can skip it.
const toStorableName = (name: string): string => {
  const title = name.trim().replace(FILE_EXTENSION, "");
  return hasVisibleText(title) && findTextReasons(title).length === 0
    ? name
    : "";
};

const attachFile = async (
  person: HumanPrincipal,
  command: AttachCommand,
  deps: GoogleDriveDeps,
): Promise<object> => {
  const { accountId, file } = await readPickedFile(person, command, deps);
  const { company_id, deal_id = null, contact_id = null } = command;
  try {
    const { rows } = await db.transaction().execute((trx) =>
      sql<{ file: object }>`
        select to_jsonb(attached) - 'fixture_run_id' as file
        from crm_private.attach_crm_file(
          ${person.saleId}, ${accountId}, ${company_id}, ${deal_id}, ${contact_id},
          ${file.id}, ${toStorableName(file.name)}, ${file.mimeType}, ${file.webViewLink}
        ) as attached
      `.execute(trx),
    );
    return rows[0].file;
  } catch (error) {
    throw toStoreError(error);
  }
};

const runCommand = async (
  req: Request,
  principal: Principal,
  deps: GoogleDriveDeps,
) => {
  if (principal.kind !== "human") throw new GoogleDriveError("human_required");
  const command = await parseCommand(req);
  switch (command.action) {
    case "picker_token":
      return getOwnDriveToken(
        principal,
        command.account_email,
        deps.getConsentDeps(),
      );
    case "attach":
      return attachFile(principal, command, deps);
  }
};

const reply = (status: number, body: object) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      ...corsHeaders,
    },
  });

const respond = async (
  req: Request,
  principal: Principal,
  deps: GoogleDriveDeps,
): Promise<Response> => {
  try {
    const data = await runCommand(req, principal, deps);
    console.warn("google-drive", JSON.stringify({ outcome: "ok" }));
    return reply(200, { data });
  } catch (error) {
    const { status, message, code } = toRedactedError(error);
    console.error("google-drive", JSON.stringify({ outcome: "refused", code }));
    return reply(status, { status, message, code });
  }
};

export const createGoogleDriveHandler =
  (deps: GoogleDriveDeps) =>
  async (req: Request): Promise<Response> =>
    OptionsMiddleware(req, (req) =>
      AuthMiddleware(req, (req) =>
        UserMiddleware(req, async (req, user) => {
          if (req.method !== "POST") {
            return createErrorResponse(405, "Method Not Allowed");
          }
          return PrincipalMiddleware("edit")(req, user, (req, principal) =>
            respond(req, principal, deps),
          );
        }),
      ),
    );

export const unavailableConsent = (): never => {
  throw new GoogleConsentError("config_invalid");
};

Deno.serve(
  createGoogleDriveHandler({ getConsentDeps: unavailableConsent, fetch }),
);
