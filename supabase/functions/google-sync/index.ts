import { z } from "../_vendor/esm/zod.js";
import {
  AuthMiddleware,
  PrincipalMiddleware,
  UserMiddleware,
} from "../_shared/authentication.ts";
import { captureCalendarPage } from "../_shared/calendarCapture.ts";
import {
  calendarAccess,
  createCalendarReader,
} from "../_shared/calendarReader.ts";
import { corsHeaders, OptionsMiddleware } from "../_shared/cors.ts";
import { CompiledQuery, db } from "../_shared/db.ts";
import { captureGmailPage } from "../_shared/gmailCapture.ts";
import { createGmailReader, gmailAccess } from "../_shared/gmailReader.ts";
import { GOOGLE_CAPABILITIES } from "../_shared/googleCapabilities.ts";
import {
  isReadableAccount,
  parseAccountEmail,
  toAccountId,
  type GoogleConnectConfig,
  type GoogleConsentStore,
} from "../_shared/googleConsent.ts";
import { createVaultConsentStore } from "../_shared/googleConsentStore.ts";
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
import type { HumanPrincipal, PrincipalAction } from "../_shared/principal.ts";
import { createErrorResponse } from "../_shared/utils.ts";
import { createLiveGoogleProvider } from "../google-connect/liveProvider.ts";
import {
  hasScheduleHeader,
  isScheduleCaller,
  type ScheduleCaller,
} from "./schedule.ts";

const MAX_BODY_LENGTH = 1024;
const LEASE_SECONDS = 300;
const MAX_PAGES_PER_RUN = 10;
const RUN_DEADLINE_MS = 90_000;
const CONNECTION_SECRET = "crm_google_connection:";

const GOOGLE_SYNC_ERRORS = {
  sync_disabled: [404, "Google sync is not enabled"],
  config_invalid: [503, "Google sync is not configured"],
  schedule_refused: [401, "The schedule secret is not valid"],
  schedule_live_only: [403, "The schedule can only run a live sync"],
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
  /** Serves a replay. A live run reads Google through `fetch`. */
  reader: GoogleSyncReader;
  fetch?: typeof globalThis.fetch;
  now: () => Date;
};

type GetEnv = GoogleSyncHandlerDeps["getEnv"];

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

const readList = (getEnv: GetEnv, name: string): string[] =>
  (getEnv(name) ?? "").split(",").map((entry) => entry.trim());

const parseAccounts = (entries: string[]): string[] => {
  const accounts = entries.map((entry) => {
    const email = parseAccountEmail(entry);
    if (!email) throw new GoogleSyncError("config_invalid");
    return email;
  });
  return [...new Set(accounts)];
};

const loadSelection = (getEnv: GetEnv): SyncSelection => {
  const labelIds = readList(getEnv, "GOOGLE_SYNC_GMAIL_LABEL_IDS");
  const query = getEnv("GOOGLE_SYNC_GMAIL_QUERY")?.trim() || undefined;
  const calendarId = getEnv("GOOGLE_SYNC_CALENDAR_ID")?.trim();
  if (!labelIds.every(Boolean) || !calendarId) {
    throw new GoogleSyncError("config_invalid");
  }
  return { gmail: { labelIds, query }, calendar: { calendarId } };
};

// The live readers refuse a Gmail query and every calendar but the primary one.
const loadLiveSelection = (getEnv: GetEnv): SyncSelection => {
  const selection = loadSelection(getEnv);
  const { gmail, calendar } = selection;
  if (gmail.query || calendar.calendarId !== "primary") {
    throw new GoogleSyncError("config_invalid");
  }
  return selection;
};

const loadConsentConfig = (getEnv: GetEnv): GoogleConnectConfig => {
  const readOptionalList = (name: string) =>
    readList(getEnv, name).filter(Boolean);
  const designatedAccounts = parseAccounts(
    readOptionalList("GOOGLE_DESIGNATED_ACCOUNTS"),
  );
  const allowedDomains = readOptionalList("GOOGLE_ALLOWED_DOMAINS").map(
    (domain) => domain.toLowerCase(),
  );
  const clientId = getEnv("GOOGLE_OAUTH_CLIENT_ID")?.trim();
  if (
    designatedAccounts.length + allowedDomains.length === 0 ||
    !allowedDomains.every((domain) => parseAccountEmail(`x@${domain}`)) ||
    !clientId ||
    !getEnv("GOOGLE_OAUTH_CLIENT_SECRET")?.trim()
  ) {
    throw new GoogleSyncError("config_invalid");
  }
  return {
    designatedAccounts,
    allowedDomains,
    clientId,
    allowedRedirectUris: [],
    authorizationEndpoint: "",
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

/** Gives the transaction the caller's fixture scope. */
const setCaller = (transactionQuery: SqlQuery, userId: string) =>
  transactionQuery("select set_config('request.jwt.claims', $1, true)", [
    JSON.stringify({ sub: userId }),
  ]);

type SyncCaller = HumanPrincipal | ScheduleCaller;

const userIdOf = (caller: SyncCaller): string | undefined =>
  caller.kind === "human" ? caller.userId : undefined;

const queryAsCaller = (
  caller: SyncCaller,
  text: string,
  params: unknown[],
): ReturnType<SqlQuery> =>
  db.transaction().execute(async (transaction) => {
    const transactionQuery = queryOn(transaction);
    const userId = userIdOf(caller);
    if (userId) await setCaller(transactionQuery, userId);
    return transactionQuery(text, params);
  });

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

type CaptureScope = {
  designatedAccounts: readonly string[];
  syncedCalendars?: readonly string[];
  callerUserId?: string;
};

const createCaptureSink = ({
  callerUserId,
  ...accounts
}: CaptureScope): GoogleSyncSink => ({
  async processPage(stream, events, transactionQuery) {
    if (callerUserId) await setCaller(transactionQuery, callerUserId);
    const page = { stream, events, ...accounts };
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

const syncAccounts = (
  accounts: string[],
  selection: SyncSelection,
  reader: GoogleSyncReader,
  now: () => Date,
  scope: CaptureScope = { designatedAccounts: accounts },
): Promise<SyncReport[]> =>
  runGoogleSync(
    {
      accounts,
      selection,
      leaseSeconds: LEASE_SECONDS,
      maxPagesPerRun: MAX_PAGES_PER_RUN,
      deadline: new Date(now().getTime() + RUN_DEADLINE_MS),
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
      sink: createCaptureSink(scope),
      cursors,
      now,
    },
  );

const runReplay = async ({
  getEnv,
  reader,
  now,
}: GoogleSyncHandlerDeps): Promise<SyncReport[]> => {
  const accounts = parseAccounts(
    readList(getEnv, "GOOGLE_DESIGNATED_ACCOUNTS"),
  );
  return syncAccounts(accounts, loadSelection(getEnv), reader, now);
};

const listConnectedAccounts = async (caller: SyncCaller) => {
  const { rows } = await queryAsCaller(
    caller,
    "select account_email from crm_private.list_google_sync_accounts($1)",
    [caller.kind === "human" ? caller.saleId : null],
  );
  return (rows as { account_email: string }[]).map(
    ({ account_email }) => account_email,
  );
};

/** Every calendar that some teammate's live run can read, not only the caller's. */
const listSyncedCalendars = async (
  caller: SyncCaller,
  config: GoogleConnectConfig,
  store: GoogleConsentStore,
): Promise<string[]> => {
  const { rows } = await queryAsCaller(
    caller,
    `select account_email, owner_sales_id from public.crm_google_accounts
     where status = 'connected' and $1 = any(capabilities)
       and fixture_run_id is not distinct from crm_private.current_fixture_run_id()`,
    [GOOGLE_CAPABILITIES.read_calendar],
  );
  const accounts = rows as {
    account_email: string;
    owner_sales_id: number | bigint;
  }[];
  return store.transact(async (tx) => {
    const calendars: string[] = [];
    for (const { account_email, owner_sales_id } of accounts) {
      const ownerSaleId = Number(owner_sales_id);
      if (await isReadableAccount(tx, account_email, ownerSaleId, config)) {
        calendars.push(account_email);
      }
    }
    return calendars;
  });
};

const runLive = async (
  { getEnv, now, fetch = globalThis.fetch }: GoogleSyncHandlerDeps,
  caller: SyncCaller,
): Promise<SyncReport[]> => {
  const config = loadConsentConfig(getEnv);
  const selection = loadLiveSelection(getEnv);
  const consentDeps = {
    config,
    store: createVaultConsentStore(),
    provider: createLiveGoogleProvider({ fetch, getEnv, now }),
    now,
  };
  const reader = readerBySource({
    gmail: createGmailReader({
      getAccess: gmailAccess(consentDeps),
      fetch,
      now,
    }),
    calendar: createCalendarReader({
      getAccess: calendarAccess(consentDeps),
      fetch,
      now,
    }),
  });
  const accounts = await listConnectedAccounts(caller);
  return syncAccounts(accounts, selection, reader, now, {
    designatedAccounts: [
      ...new Set([...accounts, ...config.designatedAccounts]),
    ],
    syncedCalendars: await listSyncedCalendars(
      caller,
      config,
      consentDeps.store,
    ),
    callerUserId: userIdOf(caller),
  });
};

type SyncMode = {
  label: { mode: string; isLive: boolean };
  requiredAction: PrincipalAction;
  agentRefusal: "approval_forbidden" | "human_required";
  run: (
    deps: GoogleSyncHandlerDeps,
    caller: SyncCaller,
  ) => Promise<SyncReport[]>;
};

const SYNC_MODES = new Map<string, SyncMode>([
  [
    "replay",
    {
      label: { mode: "replay", isLive: false },
      requiredAction: "approve",
      agentRefusal: "approval_forbidden",
      run: runReplay,
    },
  ],
  [
    "live",
    {
      label: { mode: "live", isLive: true },
      requiredAction: "edit",
      agentRefusal: "human_required",
      run: runLive,
    },
  ],
]);

const labelResponse = async (
  response: Response,
  label: SyncMode["label"],
): Promise<Response> => {
  const body = await response.json();
  return new Response(JSON.stringify({ ...body, ...label }), {
    status: response.status,
    headers: response.headers,
  });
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
  caller: SyncCaller,
  { label, run }: SyncMode,
  deps: GoogleSyncHandlerDeps,
): Promise<Response> => {
  const log = (outcome: object) =>
    JSON.stringify({
      ...(caller.kind === "human"
        ? { actorUserId: caller.userId }
        : { caller: caller.kind }),
      occurredAt: deps.now().toISOString(),
      ...label,
      ...outcome,
    });
  try {
    await assertRunRequest(req);
    const reports = await run(deps, caller);
    console.warn(
      "google-sync",
      log({ outcome: "ran", reports: countOutcomes(reports) }),
    );
    return new Response(JSON.stringify({ data: { ...label, reports } }), {
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        ...corsHeaders,
      },
    });
  } catch (error) {
    const code =
      error instanceof GoogleSyncError ? error.code : "internal_error";
    console.error("google-sync", log({ outcome: "refused", code }));
    return refuse(code);
  }
};

const respondToSchedule = async (
  req: Request,
  mode: SyncMode,
  deps: GoogleSyncHandlerDeps,
): Promise<Response> => {
  if (!(await isScheduleCaller(req, deps.getEnv))) {
    return refuse("schedule_refused");
  }
  if (req.method !== "POST") {
    return createErrorResponse(405, "Method Not Allowed");
  }
  if (!mode.label.isLive) return refuse("schedule_live_only");
  return respond(req, { kind: "schedule" }, mode, deps);
};

const respondToPerson = (
  req: Request,
  mode: SyncMode,
  deps: GoogleSyncHandlerDeps,
) =>
  AuthMiddleware(req, (req) =>
    UserMiddleware(req, async (req, user) => {
      if (req.method !== "POST") {
        return createErrorResponse(405, "Method Not Allowed");
      }
      return PrincipalMiddleware(mode.requiredAction)(
        req,
        user,
        async (req, principal) =>
          principal.kind === "human"
            ? respond(req, principal, mode, deps)
            : createErrorResponse(403, "Only people can run a sync", {
                code: mode.agentRefusal,
              }),
      );
    }),
  );

export const createGoogleSyncHandler =
  (deps: GoogleSyncHandlerDeps) =>
  async (req: Request): Promise<Response> =>
    OptionsMiddleware(req, async (req) => {
      const name = deps.getEnv("GOOGLE_SYNC_MODE")?.trim();
      if (!name) return refuse("sync_disabled");
      const mode = SYNC_MODES.get(name);
      if (!mode) return refuse("config_invalid");
      const respondToCaller = hasScheduleHeader(req)
        ? respondToSchedule
        : respondToPerson;
      return labelResponse(await respondToCaller(req, mode, deps), mode.label);
    });

Deno.serve(
  createGoogleSyncHandler({
    getEnv: (name) => Deno.env.get(name),
    reader: unavailableReader,
    now: () => new Date(),
  }),
);
