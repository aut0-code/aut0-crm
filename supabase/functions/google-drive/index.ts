import {
  AuthMiddleware,
  PrincipalMiddleware,
  UserMiddleware,
} from "../_shared/authentication.ts";
import { corsHeaders, OptionsMiddleware } from "../_shared/cors.ts";
import {
  getOwnDriveToken,
  GoogleConsentError,
  type GoogleConsentDeps,
} from "../_shared/googleConsent.ts";
import type { Principal } from "../_shared/principal.ts";
import { createErrorResponse } from "../_shared/utils.ts";
import { z } from "../_vendor/esm/zod.js";

const MAX_BODY_LENGTH = 1024;

const GOOGLE_DRIVE_ERRORS = {
  invalid_input: [400, "Invalid request"],
  human_required: [403, "Only people can use Google Drive files"],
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

const commandSchema = z.discriminatedUnion("action", [pickerTokenSchema]);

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

type GoogleDriveDeps = { getConsentDeps: () => GoogleConsentDeps };

const runCommand = async (
  req: Request,
  principal: Principal,
  { getConsentDeps }: GoogleDriveDeps,
) => {
  if (principal.kind !== "human") throw new GoogleDriveError("human_required");
  const { account_email } = await parseCommand(req);
  return getOwnDriveToken(principal, account_email, getConsentDeps());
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

Deno.serve(createGoogleDriveHandler({ getConsentDeps: unavailableConsent }));
