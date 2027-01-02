import { z } from "../_vendor/esm/zod.js";
import {
  AuthMiddleware,
  PrincipalMiddleware,
  UserMiddleware,
} from "../_shared/authentication.ts";
import { captureCalendarPage } from "../_shared/calendarCapture.ts";
import { corsHeaders, OptionsMiddleware } from "../_shared/cors.ts";
import { CompiledQuery, db } from "../_shared/db.ts";
import { captureGmailPage } from "../_shared/gmailCapture.ts";
import { parseAccountEmail, toAccountId } from "../_shared/googleConsent.ts";
import {
  createSqlSyncCursorStore,
  runGoogleSync,
  type GoogleSyncAccess,
  type GoogleSyncReader,
  type GoogleSyncSink,
  type GoogleSyncSource,
  type SyncReport,
  type SyncSelection,
} from "../_shared/googleSync.ts";
import {
  holdForReview,
  holdMeetingForReview,
} from "../_shared/matchActivity.ts";
import type { HumanPrincipal } from "../_shared/principal.ts";
import { createErrorResponse } from "../_shared/utils.ts";

const MAX_BODY_LENGTH = 1024;
const LEASE_SECONDS = 300;
const MAX_PAGES_PER_RUN = 10;
const CONNECTION_SECRET = "crm_google_connection:";
const REPLAY_LABEL = { mode: "replay", isLive: false } as const;

const GOOGLE_SYNC_ERRORS = {
  sync_disabled: [404, "Google sync is not enabled"],
  config_invalid: [503, "Google sync is not configured"],
  invalid_input: [400, "Invalid request"],
  internal_error: [500, "The sync request could not be processed"],
} as const satisfies Record<string, readonly [number, string]>;

type GoogleSyncErrorCode = keyof typeof GOOGLE_SYNC_ERRORS;

class GoogleSyncError extends Error {
  readonly code: GoogleSyncErrorCode;

  constructor(code: GoogleSyncErrorCode) {
    super(code);
    this.code = code;
  }
}

const refuse = (code: GoogleSyncErrorCode) => {
  const [status, message] = GOOGLE_SYNC_ERRORS[code];
  return createErrorResponse(status, message, { code });
};

export type GoogleSyncHandlerDeps = {
  getEnv: (name: string) => string | undefined;
  reader: GoogleSyncReader;
  now: () => Date;
};

type GetEnv = GoogleSyncHandlerDeps["getEnv"];

const refuseUnlessReplay = (getEnv: GetEnv): Response | null => {
  const mode = getEnv("GOOGLE_SYNC_MODE")?.trim();
  if (!mode) return refuse("sync_disabled");
  return mode === "replay" ? null : refuse("config_invalid");
};

const labelReplay = async (response: Response): Promise<Response> => {
  const body = await response.json();
  return new Response(JSON.stringify({ ...body, ...REPLAY_LABEL }), {
    status: response.status,
    headers: response.headers,
  });
};

const bodySchema = z.strictObject({ action: z.literal("run").optional() });

const assertRunRequest = async (req: Request) => {
  const text = await req.text();
  if (text.length > MAX_BODY_LENGTH) throw new GoogleSyncError("invalid_input");
  try {
    bodySchema.parse(text ? JSON.parse(text) : {});
  } catch {
    throw new GoogleSyncError("invalid_input");
  }
};

type ServerConfig = { accounts: string[]; selection: SyncSelection };

const loadServerConfig = (getEnv: GetEnv): ServerConfig => {
  const readList = (name: string) =>
    (getEnv(name) ?? "").split(",").map((entry) => entry.trim());
  const accounts = readList("GOOGLE_DESIGNATED_ACCOUNTS")
    .map(parseAccountEmail)
    .map((email) => {
      if (!email) throw new GoogleSyncError("config_invalid");
      return email;
    });
  const labelIds = readList("GOOGLE_SYNC_GMAIL_LABEL_IDS");
  const query = getEnv("GOOGLE_SYNC_GMAIL_QUERY")?.trim() || undefined;
  const calendarId = getEnv("GOOGLE_SYNC_CALENDAR_ID")?.trim();
  if (!labelIds.every(Boolean) || !calendarId) {
    throw new GoogleSyncError("config_invalid");
  }
  return {
    accounts: [...new Set(accounts)],
    selection: { gmail: { labelIds, query }, calendar: { calendarId } },
  };
};

type SqlQuery = Parameters<typeof createSqlSyncCursorStore>[0];

const queryOn =
  (executor: Pick<typeof db, "executeQuery">): SqlQuery =>
  (text, params) =>
    executor.executeQuery(CompiledQuery.raw(text, params));

const query = queryOn(db);

const cursors = createSqlSyncCursorStore(query, (run) =>
  db.transaction().execute((transaction) => run(queryOn(transaction))),
);

const connectionSchema = z.object({
  status: z.enum(["connected", "reconnect_needed", "disconnected"]),
});

const access: GoogleSyncAccess = {
  async connectionStatus(accountEmail) {
    const { rows } = await query(
      "select decrypted_secret as value from vault.decrypted_secrets where name = $1",
      [`${CONNECTION_SECRET}${await toAccountId(accountEmail)}`],
    );
    const [secret] = rows as { value: string }[];
    if (!secret) return "missing";
    try {
      return connectionSchema.parse(JSON.parse(secret.value)).status;
    } catch {
      return "reconnect_needed";
    }
  },
};

const createCaptureSink = (
  designatedAccounts: readonly string[],
): GoogleSyncSink => ({
  async processPage(stream, events, transactionQuery) {
    const page = { stream, events, designatedAccounts };
    if (stream.source === "gmail") {
      await captureGmailPage(page, transactionQuery, holdForReview);
    } else {
      await captureCalendarPage(page, transactionQuery, holdMeetingForReview);
    }
  },
});

const unavailableReader: GoogleSyncReader = {
  async readPage() {
    throw new Error("Google sync has no provider");
  },
};

export const readerBySource = (
  readers: Partial<Record<GoogleSyncSource, GoogleSyncReader>>,
): GoogleSyncReader => ({
  async readPage(request) {
    const reader = readers[request.stream.source] ?? unavailableReader;
    return reader.readPage(request);
  },
});

const runReplay = ({ getEnv, reader }: GoogleSyncHandlerDeps) => {
  const { accounts, selection } = loadServerConfig(getEnv);
  return runGoogleSync(
    {
      accounts,
      selection,
      leaseSeconds: LEASE_SECONDS,
      maxPagesPerRun: MAX_PAGES_PER_RUN,
    },
    {
      config: {
        designatedAccounts: accounts,
        allowedRedirectUris: [],
        clientId: "",
        authorizationEndpoint: "",
      },
      reader,
      access,
      sink: createCaptureSink(accounts),
      cursors,
    },
  );
};

const countOutcomes = (reports: SyncReport[]) =>
  reports.reduce<Partial<Record<SyncReport["outcome"], number>>>(
    (counts, { outcome }) => ({
      ...counts,
      [outcome]: (counts[outcome] ?? 0) + 1,
    }),
    {},
  );

const respond = async (
  req: Request,
  { userId }: HumanPrincipal,
  deps: GoogleSyncHandlerDeps,
): Promise<Response> => {
  const log = (outcome: object) =>
    JSON.stringify({
      actorUserId: userId,
      occurredAt: deps.now().toISOString(),
      ...REPLAY_LABEL,
      ...outcome,
    });
  try {
    await assertRunRequest(req);
    const reports = await runReplay(deps);
    console.warn(
      "google-sync",
      log({ outcome: "ran", reports: countOutcomes(reports) }),
    );
    return new Response(
      JSON.stringify({ data: { ...REPLAY_LABEL, reports } }),
      {
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
          ...corsHeaders,
        },
      },
    );
  } catch (error) {
    const code =
      error instanceof GoogleSyncError ? error.code : "internal_error";
    console.error("google-sync", log({ outcome: "refused", code }));
    return refuse(code);
  }
};

const respondToApprover = (req: Request, deps: GoogleSyncHandlerDeps) =>
  AuthMiddleware(req, (req) =>
    UserMiddleware(req, async (req, user) => {
      if (req.method !== "POST") {
        return createErrorResponse(405, "Method Not Allowed");
      }
      return PrincipalMiddleware("approve")(
        req,
        user,
        async (req, principal) =>
          principal.kind === "human"
            ? respond(req, principal, deps)
            : createErrorResponse(403, "Only people can run a sync", {
                code: "approval_forbidden",
              }),
      );
    }),
  );

export const createGoogleSyncHandler =
  (deps: GoogleSyncHandlerDeps) =>
  async (req: Request): Promise<Response> =>
    OptionsMiddleware(
      req,
      async (req) =>
        refuseUnlessReplay(deps.getEnv) ??
        labelReplay(await respondToApprover(req, deps)),
    );

Deno.serve(
  createGoogleSyncHandler({
    getEnv: (name) => Deno.env.get(name),
    reader: unavailableReader,
    now: () => new Date(),
  }),
);
