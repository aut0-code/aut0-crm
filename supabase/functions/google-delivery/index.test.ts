import type { PGlite } from "@electric-sql/pglite";
import type { Mock } from "vitest";
import { toAccountId } from "../_shared/googleConsent.ts";
import { TransportRejectedError } from "../_shared/outbox.ts";
import { createTestDatabase } from "../mcp/testDatabase.ts";
import type * as GoogleDelivery from "./index.ts";

const BIGINT_OID = 20;

const harness = vi.hoisted(() => ({
  database: undefined as PGlite | undefined,
  statements: [] as string[],
  failOn: null as string | null,
  afterClaim: null as (() => Promise<unknown>) | null,
  beforeRead: null as (() => Promise<unknown> | void) | null,
}));

vi.mock("../_shared/db.ts", () => ({ db: {} }));
vi.mock("../_vendor/esm/kysely.js", () => {
  type Fragment = { strings: readonly string[]; values: unknown[] };
  const isFragment = (value: unknown): value is Fragment =>
    typeof value === "object" && value !== null && "strings" in value;
  const compile = (fragment: Fragment, parameters: unknown[]): string =>
    fragment.strings.reduce((query, part, index) => {
      const value = fragment.values[index - 1];
      const compiled = isFragment(value)
        ? compile(value, parameters)
        : `$${parameters.push(value)}`;
      return `${query}${compiled}${part}`;
    });
  const execute = async (fragment: Fragment) => {
    const values: unknown[] = [];
    const text = compile(fragment, values);
    harness.statements.push(text.trim());
    if (harness.failOn && text.includes(harness.failOn)) {
      throw new Error(`permission denied near ${values.join(" ")}`);
    }
    if (/crm_outreach_drafts|vault\./.test(text)) await harness.beforeRead?.();
    // The deployed Postgres driver decodes every bigint as a BigInt.
    const { rows } = await harness.database!.query(text, values, {
      parsers: { [BIGINT_OID]: BigInt },
    });
    if (text.includes("claim_delivery_attempt")) await harness.afterClaim?.();
    return { rows };
  };
  return {
    sql: (strings: TemplateStringsArray, ...values: unknown[]) => ({
      strings,
      values,
      execute: () => execute({ strings, values }),
    }),
  };
});
vi.mock("../_shared/authentication.ts", async () => {
  const { createMembershipLookup, respondWithPrincipal } =
    await import("../_shared/principal.ts");
  type Next = (req: Request, extra?: unknown) => Promise<Response>;
  const readRow = async (query: string, userId: string) => {
    const { rows } = await harness.database!.query<{ value: never }>(query, [
      userId,
    ]);
    return rows[0]?.value ?? null;
  };
  const lookup = createMembershipLookup({
    findSale: (userId) =>
      readRow(
        "select to_jsonb(sale) as value from public.sales as sale where user_id = $1",
        userId,
      ),
    findAuthUser: (userId) =>
      readRow(
        `select to_jsonb(account) || jsonb_build_object('app_metadata', raw_app_meta_data) as value
         from auth.users as account where id = $1`,
        userId,
      ),
  });
  return {
    AuthMiddleware: (req: Request, next: Next) => next(req),
    UserMiddleware: (req: Request, next: Next) => {
      const id = req.headers.get("x-test-user");
      return next(req, id ? { id } : undefined);
    },
    PrincipalMiddleware:
      (action: "approve") =>
      (req: Request, user: { id: string } | undefined, next: Next) =>
        respondWithPrincipal(
          user ? { userId: user.id, client: "web" } : null,
          lookup,
          action,
          (principal) => next(req, principal),
        ),
  };
});

const ADMIN = "00000000-0000-4000-8000-000000004601";
const TEAMMATE = "00000000-0000-4000-8000-000000004602";
const APPROVER = "00000000-0000-4000-8000-000000004603";
const SENDER = "00000000-0000-4000-8000-000000004604";
const AGENT = "00000000-0000-4000-8000-000000004605";
const RUN_APPROVER = "00000000-0000-4000-8000-000000004606";
const METADATA: Record<string, object> = {
  [ADMIN]: {},
  [TEAMMATE]: {},
  [APPROVER]: { crm_role: "approver" },
  [SENDER]: { crm_role: "approver" },
  [AGENT]: {
    crm_role: "agent",
    crm_agent_id: "synthetic-agent",
    crm_scopes: ["crm:read", "crm:edit"],
  },
  [RUN_APPROVER]: { crm_role: "approver" },
};

const SALES = "sales@example.test";
const EVENTS = "events@example.test";
const OUTSIDER = "outsider@example.test";
const CONTACT_IDS: Record<string, number> = {
  [SALES]: 4601,
  [EVENTS]: 4602,
  [OUTSIDER]: 4603,
};
const SUBJECT = "SYNTH-SUBJECT";
const BODY = "SYNTH-BODY";
const MESSAGE_ID = "synthetic-message-1";
const NOW = new Date("2026-12-28T10:00:00.000Z");
const LATER = "2026-12-28T11:00:00.000Z";
const TIMEOUT_MS = 50;

const GMAIL_SEND = "https://www.googleapis.com/auth/gmail.send";
const READ_SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/calendar.readonly",
];
const CALENDAR_WRITE = "https://www.googleapis.com/auth/calendar.events";

const TEST_MODE_ENV: Record<string, string | undefined> = {
  OUTREACH_DELIVERY_ENABLED: "true",
  OUTREACH_DELIVERY_TEST_IDENTITIES: `${SALES},${EVENTS}`,
  GOOGLE_DELIVERY_MODE: "test",
  GOOGLE_DESIGNATED_ACCOUNTS: ` Sales@Example.test, ${EVENTS}`,
};

const OUTREACH_TABLES = [
  "crm_delivery_attempts",
  "crm_outreach_approval_decisions",
  "crm_outreach_draft_recipients",
  "crm_outreach_draft_revisions",
  "crm_outreach_drafts",
];

type Approved = { draftId: number; revisionId: number; contentHash: string };
type Answer = {
  status: number;
  cacheControl: string | null;
  body: { code?: string; data?: Record<string, unknown> };
};
type Handler = (req: Request) => Promise<Response>;

let database: PGlite;
let google: typeof GoogleDelivery;
let deployed: Handler;
let env: Record<string, string | undefined>;
let exposed: string[];
let sendTestMessage: Mock<
  GoogleDelivery.GoogleDeliveryProvider["sendTestMessage"]
>;
const fetchSpy = vi.fn();

const query = async <Row>(text: string, values: unknown[] = []) =>
  (await database.query<Row>(text, values)).rows;

const callAs = async <Row>(userId: string, text: string, values: unknown[]) =>
  database.transaction(async (transaction) => {
    const claims = {
      sub: userId,
      role: "authenticated",
      app_metadata: METADATA[userId],
    };
    await transaction.query(
      "select set_config('request.jwt.claims', $1, true)",
      [JSON.stringify(claims)],
    );
    await transaction.exec("set local role authenticated");
    return (await transaction.query<Row>(text, values)).rows;
  });

type DraftRow = { draft_id: number; revision_id: number; content_hash: string };

const recipient = (address: string, overrides: object = {}) => ({
  contact_id: CONTACT_IDS[address],
  recipient_address: address,
  subject: SUBJECT,
  body: BODY,
  ...overrides,
});

const prepare = async (
  recipients: object[],
  channel = "email",
): Promise<Approved> => {
  const [draft] = await callAs<DraftRow>(
    TEAMMATE,
    "select * from public.create_outreach_draft($1)",
    [JSON.stringify({ channel, recipients })],
  );
  return {
    draftId: draft.draft_id,
    revisionId: draft.revision_id,
    contentHash: draft.content_hash,
  };
};

const decide = (
  { draftId, revisionId, contentHash }: Approved,
  decision: "approved" | "rejected",
) =>
  callAs(
    APPROVER,
    "select id from public.decide_outreach_draft($1, $2, $3, $4)",
    [draftId, revisionId, contentHash, decision],
  );

const approve = async (recipients: object[], channel?: string) => {
  const draft = await prepare(recipients, channel);
  await decide(draft, "approved");
  return draft;
};

const revise = async ({ draftId, revisionId }: Approved): Promise<Approved> => {
  const [draft] = await callAs<DraftRow>(
    TEAMMATE,
    "select * from public.revise_outreach_draft($1, $2, $3)",
    [
      draftId,
      revisionId,
      JSON.stringify([recipient(EVENTS, { body: "SYNTH-BODY edited" })]),
    ],
  );
  return {
    draftId,
    revisionId: draft.revision_id,
    contentHash: draft.content_hash,
  };
};

const putSecret = (name: string, value: unknown) =>
  query(
    `insert into vault.secrets (name, decrypted_secret) values ($1, $2)
     on conflict (name) do update set decrypted_secret = excluded.decrypted_secret`,
    [name, typeof value === "string" ? value : JSON.stringify(value)],
  );

const putConnection = async (email: string, overrides: object = {}) => {
  const accountId = await toAccountId(email);
  await putSecret(`crm_google_connection:${accountId}`, {
    accountId,
    accountEmail: email,
    connectedByUserId: APPROVER,
    connectedAt: NOW.toISOString(),
    status: "connected",
    providerSubject: `subject-${email}`,
    credentialRef: `ref-${email}`,
    scopes: [...READ_SCOPES, GMAIL_SEND],
    ...overrides,
  });
};

const putCredential = (email: string, overrides: object = {}) =>
  putSecret(`crm_google_credential:ref-${email}`, {
    accessToken: `SYNTH-ACCESS-${email}`,
    refreshToken: `SYNTH-REFRESH-${email}`,
    expiresAt: LATER,
    ...overrides,
  });

const restrict = (address: string) =>
  query(
    `insert into public.contact_restrictions (contact_id, source, reason_code)
     values ($1, 'manual', 'requested')`,
    [CONTACT_IDS[address]],
  );

const retireAddress = (address: string) =>
  query(
    "update public.contact_channels set retired_at = now() where contact_id = $1",
    [CONTACT_IDS[address]],
  );

const disconnect = async (email: string) => {
  const accountId = await toAccountId(email);
  const disconnected = {
    accountId,
    accountEmail: email,
    connectedByUserId: APPROVER,
    connectedAt: NOW.toISOString(),
    status: "disconnected",
    disconnectedAt: NOW.toISOString(),
  };
  await query(
    `with disconnected as (
       update vault.secrets set decrypted_secret = $2 where name = $1
     )
     delete from vault.secrets where name = $3`,
    [
      `crm_google_connection:${accountId}`,
      JSON.stringify(disconnected),
      `crm_google_credential:ref-${email}`,
    ],
  );
};

const onReadsAfterClaim = (
  onRead: (position: number) => Promise<unknown> | void,
) => {
  harness.beforeRead = null;
  harness.afterClaim = async () => {
    let position = 0;
    harness.beforeRead = () => {
      position += 1;
      return onRead(position);
    };
  };
};

/**
 * Commits `change` just before the last policy or grant read that precedes a
 * send. A trial send finds that read, so this holds for any order of reads.
 */
const beforeLastRead = async (change: () => Promise<unknown>) => {
  let last = 0;
  onReadsAfterClaim((position) => {
    last = position;
  });
  const trial = await post(toRequest(await approve([recipient(EVENTS)])));
  expect(trial.status).toBe(200);
  sendTestMessage.mockClear();

  onReadsAfterClaim((position) => (position === last ? change() : undefined));
};

// PGlite runs queries in order, so each one lets a late request take a step.
const LATE_STEPS = 10;
const finishLateWork = async () => {
  for (let step = 0; step < LATE_STEPS; step += 1) await query("select 1");
};

const readVault = () =>
  query("select name, decrypted_secret from vault.secrets order by name");

const readAttempts = () =>
  query(
    "select state, failure_code from public.crm_delivery_attempts order by id",
  );

const readLastAttempt = async () => (await readAttempts()).at(-1);

const createHandler = () =>
  google.createGoogleDeliveryHandler({
    getEnv: (name) => env[name],
    provider: { sendTestMessage },
    now: () => NOW,
    timeoutMs: TIMEOUT_MS,
  });

const post = async (
  body: unknown,
  { user = SENDER as string | null, handler = createHandler() as Handler } = {},
): Promise<Answer> => {
  const response = await handler(
    new Request("http://localhost/functions/v1/google-delivery", {
      method: "POST",
      headers: user ? { "x-test-user": user } : {},
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
  const text = await response.text();
  exposed.push(text);
  return {
    status: response.status,
    cacheControl: response.headers.get("cache-control"),
    body: JSON.parse(text),
  };
};

const toRequest = (draft: Approved, overrides: object = {}) => ({
  ...draft,
  from: SALES,
  to: [EVENTS],
  ...overrides,
});

const outcomeOf = ({ status, body }: Answer) => `${status} ${body.code}`;

const expectDenied = (answer: Answer, denial: string) => {
  expect(outcomeOf(answer)).toBe(denial);
  expect(sendTestMessage).not.toHaveBeenCalled();
};

const expectNothingClaimed = async () =>
  expect(await readAttempts()).toEqual([]);

beforeAll(async () => {
  database = await createTestDatabase();
  harness.database = database;
  await database.exec(`
    alter table auth.users
      add column banned_until timestamptz,
      add column deleted_at timestamptz;
    alter table vault.secrets add column decrypted_secret text, add unique (name);
    create view vault.decrypted_secrets as select name, decrypted_secret from vault.secrets;
    insert into public.fixture_runs (run_id) values ('synthetic-run');
  `);
  for (const [userId, metadata] of Object.entries(METADATA)) {
    await query(
      `insert into auth.users (id, email, is_sso_user, raw_app_meta_data)
       values ($1::uuid, $2, true, $3)`,
      [userId, `person-${userId.slice(-4)}@example.test`, metadata],
    );
  }
  for (const [address, id] of Object.entries(CONTACT_IDS)) {
    await query(
      "insert into public.contacts (id, first_name) values ($1, 'Synthetic')",
      [id],
    );
    await query(
      "insert into public.contact_channels (contact_id, kind, value) values ($1, 'email', $2)",
      [id, address],
    );
  }
  vi.stubGlobal("fetch", fetchSpy);
  vi.stubGlobal("Deno", {
    env: { get: (name: string) => env[name] },
    serve: (handler: Handler) => {
      deployed = handler;
    },
  });
  google = await import("./index.ts");
}, 120_000);

afterAll(() => database?.close());

beforeEach(async () => {
  await database.exec(`
    set session_replication_role = replica;
    update public.crm_outreach_drafts set current_revision_id = null, current_revision_number = 0;
    ${OUTREACH_TABLES.map((table) => `delete from public.${table};`).join("\n")}
    delete from public.contact_restrictions;
    delete from vault.secrets;
    update public.contact_channels set retired_at = null;
    update public.contact_channels set value = '${OUTSIDER}' where contact_id = ${CONTACT_IDS[OUTSIDER]};
    update public.sales set disabled = false, fixture_run_id =
      case when user_id = '${RUN_APPROVER}' then 'synthetic-run' end;
    update auth.users set banned_until = null, deleted_at = null,
      raw_app_meta_data = case when id in ('${APPROVER}', '${SENDER}', '${RUN_APPROVER}')
        then '{"crm_role": "approver"}' else raw_app_meta_data end;
    reset session_replication_role;
  `);
  for (const email of [SALES, EVENTS]) {
    await putConnection(email);
    await putCredential(email);
  }
  env = { ...TEST_MODE_ENV };
  exposed = [];
  harness.statements = [];
  harness.failOn = null;
  harness.afterClaim = null;
  harness.beforeRead = null;
  fetchSpy.mockReset();
  sendTestMessage = vi.fn(async () => ({ messageId: MESSAGE_ID }));
  for (const method of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation((...line) => {
      exposed.push(line.map((part) => String(part?.stack ?? part)).join(" "));
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
  expect(fetchSpy).not.toHaveBeenCalled();
  for (const text of exposed) {
    expect(text).not.toMatch(/@example|SYNTH-|ref-|permission denied/);
  }
  const vaultStatements = harness.statements.filter((text) =>
    text.includes("vault."),
  );
  for (const text of vaultStatements) {
    expect(text).toMatch(/^select\s/);
    expect(text).not.toMatch(
      /vault\.(?!decrypted_secrets\b)|;|\b(insert|update|delete|merge|into)\b/i,
    );
  }
});

describe("an approved test message", () => {
  it.each([
    [SALES, EVENTS],
    [EVENTS, SALES],
  ])("reaches the provider once from %s to %s", async (from, to) => {
    const draft = await approve([recipient(to)]);
    const vaultBefore = await readVault();

    const answer = await post({ ...draft, from, to: [to] });

    expect(answer.status).toBe(200);
    expect(answer.cacheControl).toBe("no-store");
    expect(answer.body.data).toEqual({
      attemptId: expect.any(Number),
      state: "sent",
      messageId: MESSAGE_ID,
      actorUserId: SENDER,
      draftId: draft.draftId,
      revisionId: draft.revisionId,
    });
    const [{ id: saleId }] = await query<{ id: number }>(
      "select id from public.sales where user_id = $1",
      [SENDER],
    );
    expect(sendTestMessage.mock.calls).toEqual([
      [
        {
          message: { from, to, subject: SUBJECT, body: BODY },
          grant: { accessToken: `SYNTH-ACCESS-${from}`, expiresAt: LATER },
          actor: { userId: SENDER, saleId },
          ...draft,
        },
      ],
    ]);
    expect(await readAttempts()).toEqual([
      { state: "sent", failure_code: null },
    ]);
    expect(await readVault()).toEqual(vaultBefore);
  });

  it("logs who sent which message without its content", async () => {
    const draft = await approve([recipient(EVENTS)]);

    const answer = await post(toRequest(draft));

    const logged = exposed.filter((line) => line.startsWith("google-delivery"));
    expect(logged).toHaveLength(1);
    expect(JSON.parse(logged[0].replace("google-delivery ", ""))).toEqual({
      actorUserId: SENDER,
      occurredAt: NOW.toISOString(),
      draftId: draft.draftId,
      revisionId: draft.revisionId,
      attemptId: answer.body.data?.attemptId,
      messageId: MESSAGE_ID,
      outcome: "sent",
    });
  });

  it("is not sent again on retry", async () => {
    const request = toRequest(await approve([recipient(EVENTS)]));
    await post(request);

    const retry = await post(request);

    expect(outcomeOf(retry)).toBe("409 already_sent");
    expect(sendTestMessage).toHaveBeenCalledTimes(1);
    expect(await readAttempts()).toEqual([
      { state: "sent", failure_code: null },
    ]);
  });

  it("is sent once when two requests race", async () => {
    const request = toRequest(await approve([recipient(EVENTS)]));

    const answers = await Promise.all([post(request), post(request)]);

    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409]);
    expect(sendTestMessage).toHaveBeenCalledTimes(1);
    expect(await readAttempts()).toEqual([
      { state: "sent", failure_code: null },
    ]);
  });

  it.each([
    ["never answers", () => new Promise<never>(() => {})],
    [
      "fails without a clear rejection",
      async () => {
        throw new Error(`connection reset for ${EVENTS}: ${BODY}`);
      },
    ],
    ["returns no message ID", async () => ({ messageId: "" })],
    ["returns an address", async () => ({ messageId: EVENTS })],
    ["returns an oversized ID", async () => ({ messageId: "m".repeat(257) })],
    ["returns nothing", async () => undefined as never],
  ])("blocks a retry when the provider %s", async (_name, respond) => {
    const request = toRequest(await approve([recipient(EVENTS)]));
    sendTestMessage.mockImplementationOnce(respond);

    const first = await post(request);
    const retry = await post(request);

    expect(outcomeOf(first)).toBe("504 delivery_unknown");
    expect(outcomeOf(retry)).toBe("409 reconciliation_required");
    expect(sendTestMessage).toHaveBeenCalledTimes(1);
    expect(await readAttempts()).toEqual([
      { state: "reconciling", failure_code: "acceptance_unknown" },
    ]);
  });

  it("is checked again when a definite rejection is retried", async () => {
    const request = toRequest(await approve([recipient(EVENTS)]));
    sendTestMessage.mockRejectedValueOnce(
      new TransportRejectedError("mailbox_full"),
    );

    const rejected = await post(request);
    await restrict(EVENTS);
    const retry = await post(request);

    expect(rejected.body.code).toBe("transport_failed");
    expect(retry.body.code).toBe("recipient_suppressed");
    expect(sendTestMessage).toHaveBeenCalledTimes(1);
    expect(await readAttempts()).toEqual([
      { state: "failed", failure_code: "mailbox_full" },
    ]);
  });
});

describe("callers", () => {
  it.each([
    ["an anonymous caller", null, "401 unauthenticated"],
    ["a teammate", TEAMMATE, "403 approval_forbidden"],
    ["an agent", AGENT, "403 approval_forbidden"],
  ])("refuses %s", async (_name, user, denial) => {
    const request = toRequest(await approve([recipient(EVENTS)]));

    const answer = await post(request, { user });

    expectDenied(answer, denial);
    await expectNothingClaimed();
  });

  it("refuses an approver whose membership was revoked", async () => {
    const request = toRequest(await approve([recipient(EVENTS)]));
    await query("update public.sales set disabled = true where user_id = $1", [
      SENDER,
    ]);

    const answer = await post(request);

    expectDenied(answer, "403 membership_revoked");
    await expectNothingClaimed();
  });

  it("hides an ordinary draft from an approver in a fixture run", async () => {
    const request = toRequest(await approve([recipient(EVENTS)]));

    const answer = await post(request, { user: RUN_APPROVER });

    expectDenied(answer, "503 snapshot_unavailable");
    await expectNothingClaimed();
  });

  it.each([
    ["an actor", { actorUserId: APPROVER }],
    ["a sale", { saleId: 1 }],
    ["message content", { subject: "Other", body: "Other" }],
  ])("refuses a request that names %s", async (_name, spoofed) => {
    const draft = await approve([recipient(EVENTS)]);

    const answer = await post(toRequest(draft, spoofed));

    expectDenied(answer, "400 invalid_input");
    await expectNothingClaimed();
  });

  it.each([
    ["broken JSON", "{"],
    ["an array", "[]"],
    ["null", "null"],
    ["an oversized body", JSON.stringify({ from: "x".repeat(20_000) })],
  ])("refuses %s", async (_name, body) => {
    const answer = await post(body);

    expectDenied(answer, "400 invalid_input");
    expect(harness.statements).toEqual([]);
  });

  it("only accepts POST", async () => {
    const response = await createHandler()(
      new Request("http://localhost/functions/v1/google-delivery", {
        headers: { "x-test-user": SENDER },
      }),
    );

    expect(response.status).toBe(405);
  });
});

describe("configuration", () => {
  it.each([
    [
      "production defaults",
      Object.fromEntries(
        Object.keys(TEST_MODE_ENV).map((name) => [name, undefined]),
      ),
      "503 config_missing",
    ],
    [
      "delivery unset",
      { OUTREACH_DELIVERY_ENABLED: undefined },
      "403 delivery_disabled",
    ],
    [
      "delivery false",
      { OUTREACH_DELIVERY_ENABLED: "false" },
      "403 delivery_disabled",
    ],
    [
      "delivery TRUE",
      { OUTREACH_DELIVERY_ENABLED: "TRUE" },
      "403 delivery_disabled",
    ],
    [
      "a third identity",
      { OUTREACH_DELIVERY_TEST_IDENTITIES: `${SALES},${EVENTS},${OUTSIDER}` },
      "503 config_invalid",
    ],
    [
      "mode unset",
      { GOOGLE_DELIVERY_MODE: undefined },
      "403 test_mode_required",
    ],
    [
      "mode production",
      { GOOGLE_DELIVERY_MODE: "production" },
      "403 test_mode_required",
    ],
    [
      "no designated accounts",
      { GOOGLE_DESIGNATED_ACCOUNTS: undefined },
      "503 config_invalid",
    ],
    [
      "one designated account",
      { GOOGLE_DESIGNATED_ACCOUNTS: SALES },
      "503 config_invalid",
    ],
    [
      "a malformed designated account",
      { GOOGLE_DESIGNATED_ACCOUNTS: `${SALES},${EVENTS},nobody` },
      "503 config_invalid",
    ],
  ])(
    "denies with %s before reading anything",
    async (_name, change, denial) => {
      const request = toRequest(await approve([recipient(EVENTS)]));
      env = { ...env, ...change };

      const answer = await post(request);

      expectDenied(answer, denial);
      expect(harness.statements).toEqual([]);
      await expectNothingClaimed();
    },
  );

  it("denies in the deployed function by default", async () => {
    const request = toRequest(await approve([recipient(EVENTS)]));
    env = {};

    const answer = await post(request, { handler: deployed });

    expectDenied(answer, "503 config_missing");
    await expectNothingClaimed();
  });

  it("has no live provider in the deployed function even in test mode", async () => {
    const request = toRequest(await approve([recipient(EVENTS)]));
    await putCredential(SALES, { expiresAt: "2999-01-01T00:00:00.000Z" });

    const answer = await post(request, { handler: deployed });

    expectDenied(answer, "502 transport_failed");
    expect(await readAttempts()).toEqual([
      { state: "failed", failure_code: "external_delivery_disabled" },
    ]);
  });
});

describe("the sender's Google grant", () => {
  it("sends when the sender also allowed writing calendar events", async () => {
    const request = toRequest(await approve([recipient(EVENTS)]));
    await putConnection(SALES, { scopes: [GMAIL_SEND, CALENDAR_WRITE] });

    const answer = await post(request);

    expect(answer.status).toBe(200);
    expect(sendTestMessage).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      "was never connected",
      () => query("delete from vault.secrets"),
      "grant_missing",
    ],
    [
      "has no credential",
      () =>
        query(
          "delete from vault.secrets where name like 'crm_google_credential:%'",
        ),
      "grant_missing",
    ],
    [
      "is disconnected",
      () => putConnection(SALES, { status: "disconnected" }),
      "grant_disconnected",
    ],
    [
      "needs a reconnect",
      () => putConnection(SALES, { status: "reconnect_needed" }),
      "grant_reconnect_required",
    ],
    [
      "only allows reading",
      () => putConnection(SALES, { scopes: READ_SCOPES }),
      "grant_scope_missing",
    ],
    [
      "has a scope that is not a known capability",
      () =>
        putConnection(SALES, {
          scopes: [GMAIL_SEND, "https://mail.google.com/"],
        }),
      "grant_scope_excessive",
    ],
    [
      "belongs to another account",
      () => putConnection(SALES, { accountEmail: EVENTS }),
      "grant_invalid",
    ],
    [
      "is unreadable",
      async () =>
        putSecret(`crm_google_connection:${await toAccountId(SALES)}`, "{"),
      "grant_invalid",
    ],
    [
      "has an empty access token",
      () => putCredential(SALES, { accessToken: "" }),
      "grant_invalid",
    ],
    [
      "expires now",
      () => putCredential(SALES, { expiresAt: NOW.toISOString() }),
      "grant_expired",
    ],
    [
      "has no valid expiry",
      () => putCredential(SALES, { expiresAt: "never" }),
      "grant_expired",
    ],
  ])("denies when it %s, and stays unchanged", async (_name, change, code) => {
    const request = toRequest(await approve([recipient(EVENTS)]));
    await change();
    const vaultBefore = await readVault();

    const answer = await post(request);

    expectDenied(answer, `403 ${code}`);
    await expectNothingClaimed();
    expect(await readVault()).toEqual(vaultBefore);
  });
});

describe("the delivery boundary", () => {
  it.each([
    ["CC", { cc: [OUTSIDER] }, "403 cc_not_allowed"],
    ["BCC", { bcc: [OUTSIDER] }, "403 bcc_not_allowed"],
    [
      "a calendar invitation",
      { calendarInvite: { title: "Call" } },
      "403 calendar_invite_not_allowed",
    ],
    ["a second recipient", { to: [EVENTS, SALES] }, "403 extra_recipient"],
    ["another recipient", { to: [OUTSIDER] }, "403 recipient_not_allowed"],
    ["another sender", { from: OUTSIDER }, "403 recipient_not_allowed"],
    ["itself as recipient", { from: EVENTS }, "403 recipient_not_allowed"],
    ["other content", { contentHash: "f".repeat(64) }, "409 approval_stale"],
  ])("denies a request with %s", async (_name, overrides, denial) => {
    const draft = await approve([recipient(EVENTS)]);

    const answer = await post(toRequest(draft, overrides));

    expectDenied(answer, denial);
    await expectNothingClaimed();
  });

  it.each([
    [
      "the recipient's address was removed",
      () => retireAddress(EVENTS),
      "409 recipient_address_changed",
    ],
    [
      "the recipient is suppressed",
      () => restrict(EVENTS),
      "403 recipient_suppressed",
    ],
    [
      "another contact with the same address is suppressed",
      async () => {
        await query(
          "update public.contact_channels set value = $1 where contact_id = $2",
          [EVENTS, CONTACT_IDS[OUTSIDER]],
        );
        await restrict(OUTSIDER);
      },
      "403 recipient_suppressed",
    ],
    ["the draft was revised", revise, "409 approval_stale"],
    [
      "the person who approved it is no longer an approver",
      () =>
        query("update auth.users set raw_app_meta_data = '{}' where id = $1", [
          APPROVER,
        ]),
      "403 approval_revoked",
    ],
    [
      "the person who approved it is banned",
      () =>
        query(
          "update auth.users set banned_until = now() + interval '1 day' where id = $1",
          [APPROVER],
        ),
      "403 approval_revoked",
    ],
    [
      "the person who approved it was disabled",
      () =>
        query("update public.sales set disabled = true where user_id = $1", [
          APPROVER,
        ]),
      "403 approval_revoked",
    ],
  ])("denies an approved draft once %s", async (_name, change, denial) => {
    const draft = await approve([recipient(EVENTS)]);
    await change(draft);

    const answer = await post(toRequest(draft));

    expectDenied(answer, denial);
    await expectNothingClaimed();
  });

  it("denies a draft nobody approved", async () => {
    const draft = await prepare([recipient(EVENTS)]);

    const undecided = await post(toRequest(draft));
    await decide(draft, "rejected");
    const rejected = await post(toRequest(draft));

    expectDenied(undecided, "403 approval_missing");
    expectDenied(rejected, "403 approval_rejected");
    await expectNothingClaimed();
  });

  it("denies a revision that was edited after the approval", async () => {
    const edited = await revise(await approve([recipient(EVENTS)]));

    const answer = await post(toRequest(edited));

    expectDenied(answer, "403 approval_missing");
    await expectNothingClaimed();
  });

  it("denies an approved draft with two recipients", async () => {
    const draft = await approve([recipient(EVENTS), recipient(SALES)]);

    const answer = await post(toRequest(draft));

    expectDenied(answer, "403 extra_recipient");
    await expectNothingClaimed();
  });

  it("denies an approved recipient outside the test pair", async () => {
    const draft = await approve([recipient(OUTSIDER)]);

    const answers = [
      await post(toRequest(draft)),
      await post(toRequest(draft, { to: [OUTSIDER] })),
    ];

    for (const answer of answers) {
      expectDenied(answer, "403 recipient_not_allowed");
    }
    await expectNothingClaimed();
  });

  it("denies an approved text message", async () => {
    const draft = await approve(
      [recipient(EVENTS, { recipient_address: "555-010-1000", subject: null })],
      "text",
    );

    const answer = await post(toRequest(draft));

    expectDenied(answer, "503 snapshot_unavailable");
    await expectNothingClaimed();
  });

  it("denies an unknown draft", async () => {
    const draft = await approve([recipient(EVENTS)]);

    const answer = await post(toRequest(draft, { draftId: 999_999_999 }));

    expectDenied(answer, "503 snapshot_unavailable");
  });

  it.each([
    [
      "the recipient is suppressed",
      () => restrict(EVENTS),
      "403 recipient_suppressed",
      "recipient_suppressed",
    ],
    [
      "delivery is turned off",
      async () => {
        env = { ...env, OUTREACH_DELIVERY_ENABLED: undefined };
      },
      "403 delivery_disabled",
      "delivery_disabled",
    ],
    [
      "test mode ends",
      async () => {
        env = { ...env, GOOGLE_DELIVERY_MODE: undefined };
      },
      "502 transport_failed",
      "test_mode_required",
    ],
    [
      "the grant is disconnected",
      () => putConnection(SALES, { status: "disconnected" }),
      "502 transport_failed",
      "grant_disconnected",
    ],
  ])(
    "does not send when %s after the claim",
    async (_name, change, denial, failureCode) => {
      const request = toRequest(await approve([recipient(EVENTS)]));
      harness.afterClaim = change;

      const answer = await post(request);

      expectDenied(answer, denial);
      expect(await readAttempts()).toEqual([
        { state: "failed", failure_code: failureCode },
      ]);
    },
  );

  it.each([
    [
      "the recipient is suppressed",
      () => restrict(EVENTS),
      "recipient_suppressed",
    ],
    ["the draft is revised", revise, "approval_stale"],
    [
      "the recipient's address is removed",
      () => retireAddress(EVENTS),
      "recipient_address_changed",
    ],
    [
      "the person who approved it is disabled",
      () =>
        query("update public.sales set disabled = true where user_id = $1", [
          APPROVER,
        ]),
      "approval_revoked",
    ],
    [
      "delivery is turned off",
      async () => {
        env = { ...env, OUTREACH_DELIVERY_ENABLED: undefined };
      },
      "delivery_disabled",
    ],
    [
      "test mode ends",
      async () => {
        env = { ...env, GOOGLE_DELIVERY_MODE: undefined };
      },
      "test_mode_required",
    ],
    [
      "the sender is disconnected",
      () => disconnect(SALES),
      "grant_disconnected",
    ],
    [
      "the sender's connection is deleted",
      () =>
        query(
          "delete from vault.secrets where name like 'crm_google_connection:%'",
        ),
      "grant_missing",
    ],
    [
      "the sender's credential is deleted",
      () =>
        query(
          "delete from vault.secrets where name like 'crm_google_credential:%'",
        ),
      "grant_missing",
    ],
    [
      "the sender needs a reconnect",
      () => putConnection(SALES, { status: "reconnect_needed" }),
      "grant_reconnect_required",
    ],
    [
      "the sender withdraws sending",
      () => putConnection(SALES, { scopes: READ_SCOPES }),
      "grant_scope_missing",
    ],
    [
      "the sender's access expires",
      () => putCredential(SALES, { expiresAt: NOW.toISOString() }),
      "grant_expired",
    ],
    [
      "the sender's connection becomes unreadable",
      async () =>
        putSecret(`crm_google_connection:${await toAccountId(SALES)}`, "{"),
      "grant_unavailable",
    ],
  ])(
    "does not send when %s just before the last read",
    async (_name, change, failureCode) => {
      const draft = await approve([recipient(EVENTS)]);
      await beforeLastRead(() => change(draft));

      const answer = await post(toRequest(draft));

      expectDenied(answer, "502 transport_failed");
      expect(await readLastAttempt()).toEqual({
        state: "failed",
        failure_code: failureCode,
      });
    },
  );

  it.each([
    ["another contact is suppressed", () => restrict(OUTSIDER)],
    ["the recipient's account is disconnected", () => disconnect(EVENTS)],
  ])(
    "sends once when only %s just before the last read",
    async (_name, change) => {
      const request = toRequest(await approve([recipient(EVENTS)]));
      await beforeLastRead(change);

      const answer = await post(request);

      expect(answer.status).toBe(200);
      expect(sendTestMessage).toHaveBeenCalledTimes(1);
      expect(await readLastAttempt()).toEqual({
        state: "sent",
        failure_code: null,
      });
    },
  );

  it("sends with the new grant when the sender reconnects just before the last read", async () => {
    const request = toRequest(await approve([recipient(EVENTS)]));
    await beforeLastRead(async () => {
      await disconnect(SALES);
      await putSecret("crm_google_credential:ref-new", {
        accessToken: "SYNTH-ACCESS-new",
        expiresAt: LATER,
      });
      await putConnection(SALES, { credentialRef: "ref-new" });
    });

    const answer = await post(request);

    expect(answer.status).toBe(200);
    expect(sendTestMessage.mock.calls.map(([{ grant }]) => grant)).toEqual([
      { accessToken: "SYNTH-ACCESS-new", expiresAt: LATER },
    ]);
  });

  it.each([
    ["nothing else changed", async () => {}],
    ["the recipient was suppressed meanwhile", () => restrict(EVENTS)],
    ["the sender was disconnected meanwhile", () => disconnect(SALES)],
  ])(
    "does not start a send after the timeout when %s",
    async (_name, change) => {
      const request = toRequest(await approve([recipient(EVENTS)]));
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      await beforeLastRead(() => held);

      const answer = await post(request);
      await change();
      release();
      await finishLateWork();

      expectDenied(answer, "504 delivery_unknown");
      expect(await readLastAttempt()).toEqual({
        state: "reconciling",
        failure_code: "acceptance_unknown",
      });
    },
  );

  it.each([
    ["crm_outreach_drafts", "503 snapshot_unavailable"],
    ["vault.decrypted_secrets", "503 grant_unavailable"],
    ["claim_delivery_attempt", "500 attempt_not_recorded"],
  ])("denies without details when reading %s fails", async (failOn, denial) => {
    const request = toRequest(await approve([recipient(EVENTS)]));
    harness.failOn = failOn;

    const answer = await post(request);

    expectDenied(answer, denial);
    await expectNothingClaimed();
  });

  it("reports the message ID when a sent message could not be recorded", async () => {
    const request = toRequest(await approve([recipient(EVENTS)]));
    harness.failOn = "settle_delivery_attempt";

    const answer = await post(request);
    harness.failOn = null;
    const retry = await post(request);

    expect(outcomeOf(answer)).toBe("500 sent_not_recorded");
    expect(exposed.join("\n")).toContain(`"messageId":"${MESSAGE_ID}"`);
    expect(retry.body.code).toBe("reconciliation_required");
    expect(sendTestMessage).toHaveBeenCalledTimes(1);
  });
});
