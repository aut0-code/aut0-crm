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
import { type RawBuilder, sql } from "../_vendor/esm/kysely.js";
import { z } from "../_vendor/esm/zod.js";

const MAX_BODY_LENGTH = 1024;
const MAX_LINK_LENGTH = 1200;
const REQUEST_TIMEOUT_MS = 10_000;
const DRIVE_FILES_URL = "https://www.googleapis.com/drive/v3/files";
const FOLDER_MIME_TYPE = "application/vnd.google-apps.folder";
const DEFAULT_FOLDER_NAME = "Folder";
const MAX_FOLDER_NAME_LENGTH = 200;
const LINE_OR_CONTROL_CHAR = /[\p{Cc}\u2028\u2029]/u;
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
  folder_pending: [
    409,
    "Another teammate is already creating this company's Drive folder",
  ],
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

const createFolderSchema = z.strictObject({
  action: z.literal("create_folder"),
  account_email: z.string(),
  company_id: recordIdSchema,
});

const commandSchema = z.discriminatedUnion("action", [
  pickerTokenSchema,
  attachSchema,
  createFolderSchema,
]);

const driveFileSchema = z.object({
  id: z.string(),
  name: z.string(),
  mimeType: z.string(),
  webViewLink: z.string().optional(),
  trashed: z.boolean(),
});

const DRIVE_FILE_PARAMS = {
  fields: Object.keys(driveFileSchema.shape).join(","),
  supportsAllDrives: "true",
};

const generatedIdsSchema = z.object({
  ids: z.array(z.string().regex(FILE_ID)).min(1),
});

type AttachCommand = z.infer<typeof attachSchema>;
type CreateFolderCommand = z.infer<typeof createFolderSchema>;
type DriveFile = z.infer<typeof driveFileSchema> & { webViewLink: string };

type CompanyFolder = {
  google_file_id: string;
  owner_account_id: string;
  status: "pending" | "created";
};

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

type DriveRequest = {
  path?: string;
  params: Record<string, string>;
  body?: object;
};
type DriveResponse = { status: number; body: string };
type DriveSession = {
  accountId: string;
  send: (request: DriveRequest) => Promise<DriveResponse>;
};

const requestDrive = async (
  { path = "", params, body }: DriveRequest,
  accessToken: string,
  { fetch }: GoogleDriveDeps,
): Promise<DriveResponse> => {
  const headers = { Authorization: `Bearer ${accessToken}` };
  try {
    const response = await fetch(
      `${DRIVE_FILES_URL}${path}?${new URLSearchParams(params)}`,
      {
        ...(body
          ? {
              method: "POST",
              headers: { ...headers, "Content-Type": "application/json" },
              body: JSON.stringify(body),
            }
          : { headers }),
        redirect: "error",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    );
    return { status: response.status, body: await response.text() };
  } catch {
    throw new GoogleConsentError("provider_error");
  }
};

const openDriveSession = async (
  person: HumanPrincipal,
  accountEmail: string,
  deps: GoogleDriveDeps,
): Promise<DriveSession> => {
  const consentDeps = deps.getConsentDeps();
  const getAccess = (rejectedAccessToken?: string) =>
    getOwnGoogleAccess(person, accountEmail, "files", consentDeps, {
      rejectedAccessToken,
    });

  let access = await getAccess();
  let hasRefreshed = false;
  return {
    accountId: access.accountId,
    send: async (request) => {
      const response = await requestDrive(request, access.accessToken, deps);
      if (response.status !== 401 || hasRefreshed) return response;
      hasRefreshed = true;
      access = await getAccess(access.accessToken);
      return requestDrive(request, access.accessToken, deps);
    },
  };
};

const readDriveFile = ({ send }: DriveSession, fileId: string) =>
  send({ path: `/${fileId}`, params: DRIVE_FILE_PARAMS });

const parseAnswer = <T>(schema: z.ZodType<T>, body: string): T => {
  try {
    return schema.parse(JSON.parse(body));
  } catch {
    throw new GoogleConsentError("provider_error");
  }
};

const requireDriveLink = (webViewLink: string | undefined): string => {
  if (
    !webViewLink ||
    webViewLink.length > MAX_LINK_LENGTH ||
    !FILE_LINK.test(webViewLink)
  ) {
    throw new GoogleDriveError("link_refused");
  }
  return webViewLink;
};

const readPickedFile = async (
  session: DriveSession,
  fileId: string,
): Promise<DriveFile> => {
  const response = await readDriveFile(session, fileId);
  if (response.status === 403 || response.status === 404) {
    throw new GoogleDriveError("file_unavailable");
  }
  if (response.status !== 200) throw new GoogleConsentError("provider_error");

  const file = parseAnswer(driveFileSchema, response.body);
  if (file.trashed || file.id !== fileId) {
    throw new GoogleDriveError("file_unavailable");
  }
  return { ...file, webViewLink: requireDriveLink(file.webViewLink) };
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
    case "crm_folder_pending_other_account":
      return new GoogleDriveError("folder_pending");
    default:
      return new GoogleDriveError("internal_error");
  }
};

const runStoreQuery = async <T>(query: RawBuilder<T>): Promise<T> => {
  try {
    const { rows } = await db
      .transaction()
      .execute((trx) => query.execute(trx));
    return rows[0];
  } catch (error) {
    throw toStoreError(error);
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
  const session = await openDriveSession(person, command.account_email, deps);
  const file = await readPickedFile(session, command.file_id);
  const { company_id, deal_id = null, contact_id = null } = command;
  const stored = await runStoreQuery(sql<{ file: object }>`
    select to_jsonb(attached) - 'fixture_run_id' as file
    from crm_private.attach_crm_file(
      ${person.saleId}, ${session.accountId}, ${company_id}, ${deal_id}, ${contact_id},
      ${file.id}, ${toStorableName(file.name)}, ${file.mimeType}, ${file.webViewLink}
    ) as attached
  `);
  return stored.file;
};

const toFolderName = (companyName: string): string => {
  const name = companyName.trim();
  return name.length <= MAX_FOLDER_NAME_LENGTH &&
    !LINE_OR_CONTROL_CHAR.test(name) &&
    hasVisibleText(name) &&
    findTextReasons(name).length === 0
    ? name
    : DEFAULT_FOLDER_NAME;
};

const generateFolderId = async ({ send }: DriveSession): Promise<string> => {
  const response = await send({
    path: "/generateIds",
    params: { count: "1", space: "drive" },
  });
  if (response.status !== 200) throw new GoogleConsentError("provider_error");
  return parseAnswer(generatedIdsSchema, response.body).ids[0];
};

const ensureDriveFolder = async (
  session: DriveSession,
  folderId: string,
  name: string,
): Promise<string> => {
  const created = await session.send({
    params: DRIVE_FILE_PARAMS,
    body: { id: folderId, name, mimeType: FOLDER_MIME_TYPE },
  });
  const response =
    created.status === 409 ? await readDriveFile(session, folderId) : created;
  if (response.status !== 200) throw new GoogleConsentError("provider_error");

  const folder = parseAnswer(driveFileSchema, response.body);
  if (
    folder.id !== folderId ||
    folder.trashed ||
    folder.mimeType !== FOLDER_MIME_TYPE
  ) {
    throw new GoogleConsentError("provider_error");
  }
  return requireDriveLink(folder.webViewLink);
};

const createFolder = async (
  person: HumanPrincipal,
  { account_email, company_id }: CreateFolderCommand,
  deps: GoogleDriveDeps,
): Promise<CompanyFolder> => {
  const session = await openDriveSession(person, account_email, deps);
  const { saleId } = person;
  const { accountId } = session;

  const { context } = await runStoreQuery(sql<{
    context: { company_name: string; folder: CompanyFolder | null };
  }>`
    select crm_private.get_company_drive_folder_context(
      ${saleId}, ${accountId}, ${company_id}
    ) as context
  `);

  const reserveFolder = async () => {
    const folderId = await generateFolderId(session);
    const reserved = await runStoreQuery(sql<{ folder: CompanyFolder }>`
      select to_jsonb(reserved) - 'fixture_run_id' as folder
      from crm_private.reserve_company_drive_folder(
        ${saleId}, ${accountId}, ${company_id}, ${folderId}
      ) as reserved
    `);
    return reserved.folder;
  };
  const folder = context.folder ?? (await reserveFolder());
  if (folder.status === "created") return folder;
  if (folder.owner_account_id !== accountId) {
    throw new GoogleDriveError("folder_pending");
  }

  const folderId = folder.google_file_id;
  const webViewLink = await ensureDriveFolder(
    session,
    folderId,
    toFolderName(context.company_name),
  );
  const completed = await runStoreQuery(sql<{ folder: CompanyFolder }>`
    select to_jsonb(completed) - 'fixture_run_id' as folder
    from crm_private.complete_company_drive_folder(
      ${saleId}, ${accountId}, ${company_id}, ${folderId}, ${webViewLink}
    ) as completed
  `);
  return completed.folder;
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
    case "create_folder":
      return createFolder(principal, command, deps);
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
