import type { PGlite } from "@electric-sql/pglite";
import type { Mock } from "vitest";
import { hang } from "../_shared/fakeGmail.ts";
import {
  captureGmailPage,
  type HoldForReview,
} from "../_shared/gmailCapture.ts";
import {
  toAccountId,
  type GoogleOAuthProvider,
} from "../_shared/googleConsent.ts";
import { TransportRejectedError } from "../_shared/outbox.ts";
import { sha256Hex } from "../_shared/googleSync.ts";
import { holdForReview } from "../_shared/matchActivity.ts";
import { createTestDatabase } from "../mcp/testDatabase.ts";
import type * as GoogleDelivery from "./index.ts";
import type * as VaultConsentStore from "./vaultConsentStore.ts";

const harness = vi.hoisted(() => ({
  database: undefined as PGlite | undefined,
  statements: [] as string[],
  failOn: null as string | null,
  afterClaim: null as (() => Promise<unknown>) | null,
  beforeRead: null as (() => Promise<unknown> | void) | null,
}));

const runStatement = vi.hoisted(
  () =>
    async (
      executor: Pick<PGlite, "query">,
      text: string,
      values: unknown[] = [],
    ) => {
      harness.statements.push(text.trim());
      if (harness.failOn && text.includes(harness.failOn)) {
        throw new Error(`permission denied near ${values.join(" ")}`);
      }
      // The deployed Postgres driver decodes every bigint as a BigInt.
      return executor.query(text, values, { parsers: { 20: BigInt } });
    },
);

vi.mock("../_shared/db.ts", () => ({
  CompiledQuery: {
    raw: (text: string, parameters: unknown[]) => ({ text, parameters }),
  },
  db: {
    transaction: () => ({
      execute: (work: (trx: unknown) => Promise<unknown>) =>
        harness.database!.transaction((transaction) =>
          work({
            query: transaction.query.bind(transaction),
            executeQuery: (compiled: { text: string; parameters: unknown[] }) =>
              runStatement(transaction, compiled.text, compiled.parameters),
          }),
        ),
    }),
  },
}));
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
  const execute = async (fragment: Fragment, executor: object) => {
    const transaction = "query" in executor ? (executor as PGlite) : null;
    const values: unknown[] = [];
    const text = compile(fragment, values);
    // PGlite holds a query outside an open transaction until it ends, so a hook
    // that queries inside one would never return.
    if (!transaction && /crm_outreach_drafts|vault\./.test(text)) {
      await harness.beforeRead?.();
    }
    const { rows } = await runStatement(
      transaction ?? harness.database!,
      text,
      values,
    );
    if (text.includes("claim_delivery_attempt")) await harness.afterClaim?.();
    return { rows };
  };
  return {
    sql: (strings: TemplateStringsArray, ...values: unknown[]) => ({
      strings,
      values,
      execute: (executor: object) => execute({ strings, values }, executor),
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
      (action: "approve" | "edit") =>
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
const FAR_FUTURE = "2999-01-01T00:00:00.000Z";
const SLOW_READ_MS = 100;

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

const AUTHOR_INBOX = "person-4602@example.test";
const APPROVER_INBOX = "person-4603@example.test";
const SENDER_INBOX = "person-4604@example.test";
const MERGE_WINNER = 4604;
const LIVE_ENV: Record<string, string | undefined> = {
  OUTREACH_DELIVERY_ENABLED: "true",
  GOOGLE_DELIVERY_MODE: "live",
  GOOGLE_CONNECT_MODE: "live",
  GOOGLE_ALLOWED_DOMAINS: "example.test",
  GOOGLE_OAUTH_CLIENT_ID: "synthetic-client",
  GOOGLE_OAUTH_CLIENT_SECRET: "synthetic-secret",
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
let vaultConsentStore: typeof VaultConsentStore;
let deployed: Handler;
let env: Record<string, string | undefined>;
let exposed: string[];
let sendTestMessage: Mock<
  GoogleDelivery.GoogleDeliveryProvider["sendTestMessage"]
>;
const fetchSpy = vi.fn();
const refreshGrant = vi.fn<GoogleOAuthProvider["refreshGrant"]>();

type GmailRequest = { method: string; token: string | null; email: string };
type SentMessage = {
  id: string;
  threadId: string;
  labelIds: string[];
  internalDate: string;
  payload: { headers: { name: string; value: string }[] };
};
let gmailRequests: GmailRequest[];
let gmailAnswers: (number | "accept-then-hang")[];
let gmailReadStatus: number;
let sentMail: SentMessage[];
let beforeReadBack: (() => Promise<unknown>) | null;
let beforeSentList: (() => Promise<unknown>) | null;
let clock: () => Date;

const decodeRaw = (raw: string) =>
  atob(raw.replaceAll("-", "+").replaceAll("_", "/"));

const acceptMessage = (email: string): SentMessage => {
  const id = `18c${String(sentMail.length + 1).padStart(13, "0")}`;
  const [head] = email.split("\r\n\r\n");
  const message = {
    id,
    threadId: id,
    labelIds: ["SENT"],
    internalDate: String(clock().getTime()),
    payload: {
      headers: [
        ...head.split("\r\n").map((line) => {
          const [name, ...value] = line.split(": ");
          return { name, value: value.join(": ") };
        }),
        { name: "Message-ID", value: `<${id}@mail.example.test>` },
      ],
    },
  };
  sentMail = [...sentMail, message];
  return message;
};

const fakeGmail: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  const method = init?.method ?? "GET";
  const token = new Headers(init?.headers).get("authorization");
  const email = init?.body ? decodeRaw(JSON.parse(String(init.body)).raw) : "";
  gmailRequests.push({ method, token, email });
  if (method === "POST") {
    const answer = gmailAnswers.shift() ?? 200;
    if (typeof answer === "number" && answer !== 200) {
      return Response.json({}, { status: answer });
    }
    const { id, threadId } = acceptMessage(email);
    if (answer === "accept-then-hang") {
      vi.runAllTimers();
      return hang(init!.signal!);
    }
    return Response.json({ id, threadId });
  }
  if (gmailReadStatus !== 200) {
    return Response.json({}, { status: gmailReadStatus });
  }
  const id = url.pathname.split("/").at(-1);
  if (id === "messages") {
    await beforeSentList?.();
    const [, address] = /^to:(\S+) /.exec(url.searchParams.get("q")!)!;
    const found = sentMail.filter(({ payload }) =>
      payload.headers.some(
        ({ name, value }) => name === "To" && value.includes(address),
      ),
    );
    return Response.json({ messages: found.map(({ id }) => ({ id })) });
  }
  await beforeReadBack?.();
  return Response.json(sentMail.find((message) => message.id === id));
};

const gmailSends = () =>
  gmailRequests.filter(({ method }) => method === "POST");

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
  senderAccountId?: string,
): Promise<Approved> => {
  const [draft] = await callAs<DraftRow>(
    TEAMMATE,
    "select * from public.create_outreach_draft($1)",
    [
      JSON.stringify({
        channel,
        recipients,
        sender_account_id: senderAccountId,
      }),
    ],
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

const readSaleId = async (userId: string) => {
  const [{ id }] = await query<{ id: number }>(
    "select id from public.sales where user_id = $1",
    [userId],
  );
  return id;
};

const connectInbox = async (userId: string, email: string) => {
  const ownerSaleId = await readSaleId(userId);
  await putConnection(email, { connectedByUserId: userId, ownerSaleId });
  await putCredential(email);
  await query(
    `insert into public.crm_google_accounts
       (account_id, account_email, owner_sales_id, capabilities, status, connected_at)
     values ($1, $2, $3, $4, 'connected', $5)`,
    [
      await toAccountId(email),
      email,
      ownerSaleId,
      [...READ_SCOPES, GMAIL_SEND],
      NOW,
    ],
  );
};

const disconnectInbox = async (email: string) => {
  await disconnect(email);
  await query(
    `update public.crm_google_accounts
     set status = 'disconnected', capabilities = '{}', disconnected_at = $2
     where account_email = $1`,
    [email, NOW],
  );
};

const mergeContact = (address: string) =>
  query(
    "insert into crm_private.contact_merges (loser_id, winner_id) values ($1, $2)",
    [CONTACT_IDS[address], MERGE_WINNER],
  );

const approveLive = async (
  addresses: string[],
  from = AUTHOR_INBOX,
  overrides: object = {},
) => {
  const draft = await prepare(
    addresses.map((address) => recipient(address, overrides)),
    "email",
    await toAccountId(from),
  );
  await decide(draft, "approved");
  return { ...draft, from, to: addresses };
};

const readRecipients = ({ body }: Answer) =>
  body.data?.recipients as {
    contactId: number;
    state: string;
    code?: string;
  }[];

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
const beforeLastRead = async (
  change: () => Promise<unknown>,
  sendTrial = async () => post(toRequest(await approve([recipient(EVENTS)]))),
) => {
  let last = 0;
  onReadsAfterClaim((position) => {
    last = position;
  });
  const trial = await sendTrial();
  expect(trial.status).toBe(200);
  sendTestMessage.mockClear();

  onReadsAfterClaim((position) => (position === last ? change() : undefined));
};

/**
 * Keeps the send timeout from passing until a test runs the timers. A short
 * real one would also cover database work, which a busy machine slows down.
 */
const holdSendTimeout = () =>
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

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
    now: () => clock(),
    live: {
      fetch: fakeGmail,
      store: vaultConsentStore.createVaultConsentStore(),
      provider: { refreshGrant } as unknown as GoogleOAuthProvider,
    },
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
    alter table vault.secrets add column decrypted_secret text, add unique (name);
    create view vault.decrypted_secrets as select name, decrypted_secret from vault.secrets;
    create or replace function vault.create_secret(text, text) returns uuid language sql
      as $$ insert into vault.secrets (decrypted_secret, name) values ($1, $2) returning id $$;
    insert into public.fixture_runs (run_id) values ('synthetic-run');
    insert into public.contacts (id, first_name) values (${MERGE_WINNER}, 'Synthetic');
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
  vaultConsentStore = await import("./vaultConsentStore.ts");
}, 120_000);

afterAll(() => database?.close());

beforeEach(async () => {
  await database.exec(`
    set session_replication_role = replica;
    update public.crm_outreach_drafts set current_revision_id = null, current_revision_number = 0;
    ${OUTREACH_TABLES.map((table) => `delete from public.${table};`).join("\n")}
    delete from public.crm_activity_participants;
    delete from public.crm_activity_events;
    delete from crm_private.gmail_message_copies;
    delete from public.contact_restrictions;
    delete from crm_private.contact_merges;
    delete from public.crm_google_accounts;
    delete from vault.secrets;
    update public.contact_channels set retired_at = null;
    update public.contact_channels set contact_id = ${CONTACT_IDS[EVENTS]} where contact_id = ${MERGE_WINNER};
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
  refreshGrant.mockReset();
  gmailRequests = [];
  gmailAnswers = [];
  gmailReadStatus = 200;
  sentMail = [];
  beforeReadBack = null;
  beforeSentList = null;
  clock = () => NOW;
  sendTestMessage = vi.fn(async () => ({ messageId: MESSAGE_ID }));
  for (const method of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation((...line) => {
      exposed.push(line.map((part) => String(part?.stack ?? part)).join(" "));
    });
  }
});

afterEach(() => {
  vi.useRealTimers();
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
    [
      "never answers",
      () => {
        vi.runAllTimers();
        return new Promise<never>(() => {});
      },
    ],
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
    holdSendTimeout();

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
      "403 test_mode_required",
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
      await beforeLastRead(() => {
        vi.runAllTimers();
        return held;
      });
      holdSendTimeout();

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

describe("the audit log of a test message", () => {
  const readOutcomes = () =>
    exposed
      .filter((line) => line.startsWith("google-delivery"))
      .map((line) => JSON.parse(line.replace("google-delivery ", "")))
      .map(({ outcome, code }) => ({ outcome, code }));

  it("says sent_unrecorded, not refused, when a sent message could not be recorded", async () => {
    const request = toRequest(await approve([recipient(EVENTS)]));
    harness.failOn = "settle_delivery_attempt";

    await post(request);

    expect(readOutcomes()).toEqual([
      { outcome: "sent_unrecorded", code: "sent_not_recorded" },
    ]);
  });

  it("says reconciling, not refused or sent_unrecorded, when acceptance is unknown", async () => {
    const request = toRequest(await approve([recipient(EVENTS)]));
    sendTestMessage.mockRejectedValueOnce(new Error("connection reset"));

    await post(request);

    expect(readOutcomes()).toEqual([
      { outcome: "reconciling", code: "delivery_unknown" },
    ]);
  });
});

describe("a slow database", () => {
  const readSlowlyAfterClaim = () =>
    onReadsAfterClaim(
      () => new Promise((resolve) => setTimeout(resolve, SLOW_READ_MS)),
    );

  it("does not stop a test-mode send", async () => {
    const request = toRequest(await approve([recipient(EVENTS)]));
    readSlowlyAfterClaim();

    const answer = await post(request);

    expect(answer.status).toBe(200);
    expect(await readLastAttempt()).toEqual({
      state: "sent",
      failure_code: null,
    });
  });

  it("does not stop a live send", async () => {
    await connectInbox(TEAMMATE, AUTHOR_INBOX);
    env = { ...LIVE_ENV };
    const request = await approveLive([EVENTS]);
    readSlowlyAfterClaim();

    const answer = await post(request, { user: TEAMMATE });

    expect(readRecipients(answer)).toEqual([
      expect.objectContaining({ contactId: 4602, state: "sent" }),
    ]);
  });
});

describe("live delivery", () => {
  const postAsAuthor = (body: unknown) => post(body, { user: TEAMMATE });

  beforeEach(async () => {
    await connectInbox(TEAMMATE, AUTHOR_INBOX);
    env = { ...LIVE_ENV };
  });

  it("sends a three-person draft as three single-recipient requests and retries only the rejected one", async () => {
    const addresses = [SALES, EVENTS, OUTSIDER];
    const request = await approveLive(addresses);
    gmailAnswers = [200, 403, 200];

    const first = await postAsAuthor(request);

    expect(first.status).toBe(200);
    expect(first.cacheControl).toBe("no-store");
    expect(first.body.data).toMatchObject({
      draftId: request.draftId,
      revisionId: request.revisionId,
      actorUserId: TEAMMATE,
    });
    expect(readRecipients(first)).toEqual([
      expect.objectContaining({ contactId: 4601, state: "sent" }),
      expect.objectContaining({
        contactId: 4602,
        state: "failed",
        code: "transport_failed",
      }),
      expect.objectContaining({ contactId: 4603, state: "sent" }),
    ]);
    const emails = gmailSends().map(({ email }) => email);
    expect(emails).toHaveLength(3);
    addresses.forEach((address, index) => {
      expect(emails[index].match(/^To:.*$/gm)).toEqual([
        `To: Synthetic <${address}>`,
      ]);
      expect(emails[index]).not.toMatch(/^b?cc:/im);
      for (const other of addresses.filter((item) => item !== address)) {
        expect(emails[index]).not.toContain(other);
      }
    });
    expect(await readAttempts()).toEqual([
      { state: "sent", failure_code: null },
      { state: "failed", failure_code: "gmail_forbidden" },
      { state: "sent", failure_code: null },
    ]);

    gmailRequests = [];
    const retry = await postAsAuthor(request);

    expect(readRecipients(retry).map(({ state }) => state)).toEqual([
      "already_sent",
      "sent",
      "already_sent",
    ]);
    expect(gmailSends()).toHaveLength(1);
    expect(gmailSends()[0].email).toContain(`<${EVENTS}>`);
    expect(
      await query(
        `select contact_id, state from public.crm_delivery_attempts
         where state <> 'failed' order by contact_id`,
      ),
    ).toEqual([
      { contact_id: 4601, state: "sent" },
      { contact_id: 4602, state: "sent" },
      { contact_id: 4603, state: "sent" },
    ]);
  });

  it("logs one line for each recipient without content", async () => {
    const request = await approveLive([SALES, EVENTS]);
    gmailAnswers = [200, 403];

    await postAsAuthor({ ...request, action: "send" });

    const logged = exposed
      .filter((line) => line.startsWith("google-delivery"))
      .map((line) => JSON.parse(line.replace("google-delivery ", "")));
    const shared = {
      actorUserId: TEAMMATE,
      occurredAt: NOW.toISOString(),
      draftId: request.draftId,
      revisionId: request.revisionId,
      attemptId: expect.any(Number),
    };
    expect(logged).toEqual([
      {
        ...shared,
        contactId: 4601,
        messageId: expect.stringMatching(/^18c0+1$/),
        outcome: "sent",
      },
      {
        ...shared,
        contactId: 4602,
        code: "transport_failed",
        outcome: "failed",
      },
    ]);
  });

  it("lets the approver send from their own inbox", async () => {
    await connectInbox(APPROVER, APPROVER_INBOX);
    const request = await approveLive([EVENTS], APPROVER_INBOX);

    const answer = await post(request, { user: APPROVER });

    expect(readRecipients(answer)).toEqual([
      expect.objectContaining({ contactId: 4602, state: "sent" }),
    ]);
    expect(gmailSends()).toEqual([
      expect.objectContaining({
        token: `Bearer SYNTH-ACCESS-${APPROVER_INBOX}`,
        email: expect.stringMatching(/^From:.*<?person-4603@example\.test>?/),
      }),
    ]);
  });

  it.each([
    ["the approver uses the author's inbox", APPROVER, AUTHOR_INBOX],
    ["the sender neither wrote nor approved it", SENDER, SENDER_INBOX],
  ])("refuses when %s", async (_name, user, from) => {
    await connectInbox(SENDER, SENDER_INBOX);
    const request = await approveLive([EVENTS], from);

    const answer = await post(request, { user });

    expect(outcomeOf(answer)).toBe("403 sender_not_allowed");
    expect(gmailRequests).toEqual([]);
    await expectNothingClaimed();
  });

  it("refuses an inbox that the approved draft does not name", async () => {
    await connectInbox(APPROVER, APPROVER_INBOX);
    const request = await approveLive([EVENTS]);

    const answer = await post(
      { ...request, from: APPROVER_INBOX },
      { user: APPROVER },
    );

    expect(outcomeOf(answer)).toBe("403 sender_not_allowed");
    expect(gmailRequests).toEqual([]);
    await expectNothingClaimed();
  });

  const restrictWinner = async () => {
    await mergeContact(EVENTS);
    await query(
      `insert into public.contact_restrictions (contact_id, source, reason_code)
       values ($1, 'manual', 'requested')`,
      [MERGE_WINNER],
    );
  };

  it.each([
    ["do-not-contact is added", () => restrict(EVENTS), "recipient_suppressed"],
    [
      "do-not-contact is added to the merge winner",
      restrictWinner,
      "recipient_suppressed",
    ],
    ["the draft is edited", revise, "409 approval_stale"],
    [
      "the account is disconnected",
      () => disconnectInbox(AUTHOR_INBOX),
      "403 sender_not_allowed",
    ],
    [
      "only the stored connection is disconnected",
      async () =>
        putConnection(AUTHOR_INBOX, {
          ownerSaleId: await readSaleId(TEAMMATE),
          status: "disconnected",
          disconnectedAt: NOW.toISOString(),
        }),
      "409 connection_disconnected",
    ],
  ])(
    "stops before any Gmail request when %s after the approval",
    async (_name, change, denial) => {
      const request = await approveLive([EVENTS]);
      await change(request);

      const answer = await postAsAuthor(request);

      if (answer.status === 200) {
        expect(readRecipients(answer)).toEqual([
          { contactId: 4602, state: "denied", code: denial },
        ]);
      } else {
        expect(outcomeOf(answer)).toBe(denial);
      }
      expect(gmailRequests).toEqual([]);
      await expectNothingClaimed();
    },
  );

  it.each([
    ["do-not-contact is added", () => restrict(EVENTS), "recipient_suppressed"],
    [
      "do-not-contact is added to the merge winner",
      restrictWinner,
      "recipient_suppressed",
    ],
    ["the draft is edited", revise, "approval_stale"],
    [
      "the address is removed",
      () => retireAddress(EVENTS),
      "recipient_address_changed",
    ],
    [
      "the account is disconnected",
      () => disconnectInbox(AUTHOR_INBOX),
      "grant_disconnected",
    ],
  ])(
    "stops before any Gmail request when %s just before the last read",
    async (_name, change, failureCode) => {
      const request = await approveLive([EVENTS]);
      await beforeLastRead(
        () => change(request),
        async () => postAsAuthor(await approveLive([EVENTS])),
      );
      gmailRequests = [];

      const answer = await postAsAuthor(request);

      expect(readRecipients(answer)).toEqual([
        expect.objectContaining({
          contactId: 4602,
          state: "failed",
          code: "transport_failed",
        }),
      ]);
      expect(gmailRequests).toEqual([]);
      expect(await readLastAttempt()).toEqual({
        state: "failed",
        failure_code: failureCode,
      });
    },
  );

  it("still sends after a merge moved the address to the winner", async () => {
    const request = await approveLive([EVENTS]);
    await mergeContact(EVENTS);
    await query(
      "update public.contact_channels set contact_id = $1 where contact_id = $2",
      [MERGE_WINNER, CONTACT_IDS[EVENTS]],
    );

    const answer = await postAsAuthor(request);

    expect(readRecipients(answer)[0].state).toBe("sent");
  });

  it("sends to the other recipients when one must not be contacted", async () => {
    const request = await approveLive([SALES, EVENTS, OUTSIDER]);
    await restrict(EVENTS);

    const answer = await postAsAuthor(request);

    expect(readRecipients(answer).map(({ state }) => state)).toEqual([
      "sent",
      "denied",
      "sent",
    ]);
    expect(gmailSends()).toHaveLength(2);
  });

  it("does not send again when it is unknown whether Gmail accepted", async () => {
    const request = await approveLive([EVENTS]);
    gmailAnswers = [500];

    const first = await postAsAuthor(request);
    const retry = await postAsAuthor(request);

    expect([first, retry].map((answer) => readRecipients(answer)[0])).toEqual([
      expect.objectContaining({
        state: "reconciling",
        code: "delivery_unknown",
      }),
      expect.objectContaining({
        state: "reconciling",
        code: "reconciliation_required",
      }),
    ]);
    expect(gmailSends()).toHaveLength(1);
  });

  it("reports the message ID when a sent message could not be recorded", async () => {
    const request = await approveLive([EVENTS]);
    harness.failOn = "settle_delivery_attempt";

    const answer = await postAsAuthor(request);

    expect(readRecipients(answer)).toEqual([
      {
        contactId: 4602,
        state: "sent_unrecorded",
        code: "sent_not_recorded",
        attemptId: expect.any(Number),
        messageId: expect.stringMatching(/^18c0+1$/),
      },
    ]);
  });

  describe("with an old token", () => {
    // A refresh stores the new token, which the shared check forbids elsewhere.
    afterEach(() => {
      harness.statements = [];
    });

    it("stores a refreshed token and sends with it", async () => {
      await putCredential(AUTHOR_INBOX, { expiresAt: NOW.toISOString() });
      const grant = {
        accessToken: "SYNTH-ACCESS-new",
        refreshToken: "SYNTH-REFRESH-new",
        expiresAt: LATER,
      };
      refreshGrant.mockResolvedValueOnce({ ok: true, grant });
      const request = await approveLive([EVENTS]);

      const answer = await postAsAuthor(request);

      expect(readRecipients(answer)[0].state).toBe("sent");
      expect(gmailSends().map(({ token }) => token)).toEqual([
        "Bearer SYNTH-ACCESS-new",
      ]);
      const [stored] = await query<{ decrypted_secret: string }>(
        "select decrypted_secret from vault.secrets where name = $1",
        [`crm_google_credential:ref-${AUTHOR_INBOX}`],
      );
      expect(JSON.parse(stored.decrypted_secret)).toEqual(grant);
    });

    it("allows a retry when Gmail refused the token and no other is available", async () => {
      const request = await approveLive([EVENTS]);
      gmailAnswers = [401];
      refreshGrant.mockResolvedValueOnce({
        ok: false,
        reason: "provider_error",
      });

      const first = await postAsAuthor(request);
      const afterFirst = await readAttempts();
      const retry = await postAsAuthor(request);

      expect(readRecipients(first)[0].state).toBe("failed");
      expect(afterFirst).toEqual([
        { state: "failed", failure_code: "provider_unavailable" },
      ]);
      expect(readRecipients(retry)[0].state).toBe("sent");
    });
  });

  it.each([
    [
      "delivery is off",
      { OUTREACH_DELIVERY_ENABLED: undefined },
      "403 delivery_disabled",
    ],
    [
      "Google consent is simulated",
      { GOOGLE_CONNECT_MODE: "test" },
      "503 config_invalid",
    ],
    [
      "no account may connect",
      { GOOGLE_ALLOWED_DOMAINS: undefined },
      "503 config_invalid",
    ],
    [
      "the client secret is missing",
      { GOOGLE_OAUTH_CLIENT_SECRET: undefined },
      "503 config_invalid",
    ],
  ])(
    "denies before reading anything when %s",
    async (_name, change, denial) => {
      const request = await approveLive([EVENTS]);
      env = { ...env, ...change };

      const answer = await postAsAuthor(request);

      expect(outcomeOf(answer)).toBe(denial);
      expect(harness.statements).toEqual([]);
      expect(gmailRequests).toEqual([]);
    },
  );

  it.each([
    ["CC", { cc: [OUTSIDER] }, "403 cc_not_allowed"],
    ["BCC", { bcc: [OUTSIDER] }, "403 bcc_not_allowed"],
    ["an unknown action", { action: "resend" }, "400 invalid_input"],
    ["send fields to reconcile", { action: "reconcile" }, "400 invalid_input"],
  ])("refuses a live request with %s", async (_name, overrides, denial) => {
    const request = await approveLive([EVENTS]);

    const answer = await postAsAuthor({ ...request, ...overrides });

    expect(outcomeOf(answer)).toBe(denial);
    expect(gmailRequests).toEqual([]);
    await expectNothingClaimed();
  });

  it("test mode still refuses a member without approve", async () => {
    const request = await approveLive([EVENTS]);
    env = { ...LIVE_ENV, ...TEST_MODE_ENV };

    const answer = await postAsAuthor(request);

    expectDenied(answer, "403 approval_forbidden");
    expect(gmailRequests).toEqual([]);
    await expectNothingClaimed();
  });

  it("mode unset sends nothing even with live env present", async () => {
    await connectInbox(APPROVER, APPROVER_INBOX);
    const request = await approveLive([EVENTS], APPROVER_INBOX);
    env = { ...LIVE_ENV, GOOGLE_DELIVERY_MODE: undefined };

    const answers = [
      await post(request, { user: APPROVER }),
      await post(request, { user: TEAMMATE }),
      await post(request, { user: APPROVER, handler: deployed }),
    ];

    expect(answers.map(outcomeOf)).toEqual([
      "503 config_missing",
      "403 approval_forbidden",
      "503 config_missing",
    ]);
    expect(sendTestMessage).not.toHaveBeenCalled();
    expect(gmailRequests).toEqual([]);
    await expectNothingClaimed();
  });

  const readActivities = () =>
    query(
      `select event.source_event_id, event.channel, event.direction, event.occurred_at,
         event.summary, event.source_url, event.contact_id,
         (select array_agg(contact_id) filter (where contact_id is not null)
          from public.crm_activity_participants where event_id = event.id) as contacts,
         (select array_agg(sales_id) filter (where sales_id is not null)
          from public.crm_activity_participants where event_id = event.id) as sales
       from public.crm_activity_events as event order by event.id`,
    );

  const activityOf = async (
    { id, internalDate }: SentMessage,
    contactId = CONTACT_IDS[EVENTS],
  ) => ({
    source_event_id: await sha256Hex(`<${id}@mail.example.test>`),
    channel: "email",
    direction: "outbound",
    occurred_at: new Date(Number(internalDate)),
    summary: "Sent a sales email",
    source_url: `https://mail.google.com/mail/u/0/#all/${id}`,
    contact_id: contactId,
    contacts: [contactId],
    sales: [await readSaleId(TEAMMATE)],
  });

  const captureSentMail = async (
    hold: HoldForReview = async () => {
      throw new Error("Nothing should be held for review");
    },
    userId?: string,
  ) => {
    const page = {
      stream: {
        accountEmail: AUTHOR_INBOX,
        accountId: await toAccountId(AUTHOR_INBOX),
        source: "gmail" as const,
      },
      events: sentMail.map((payload) => ({
        eventKey: payload.id,
        providerItemId: payload.id,
        payload,
      })),
      designatedAccounts: [AUTHOR_INBOX],
    };
    return database.transaction(async (transaction) => {
      if (userId) {
        await transaction.query(
          "select set_config('request.jwt.claims', $1, true)",
          [JSON.stringify({ sub: userId, role: "authenticated" })],
        );
      }
      return captureGmailPage(
        page,
        (text, params) => transaction.query(text, params),
        hold,
      );
    });
  };

  describe("the timeline", () => {
    it("capture of the sent message adds no second entry after delivery logged it", async () => {
      const answer = await postAsAuthor(await approveLive([EVENTS]));
      const logged = await readActivities();

      const report = await captureSentMail();

      expect(readRecipients(answer)[0]).not.toHaveProperty("timeline");
      expect(logged).toEqual([await activityOf(sentMail[0])]);
      expect(report).toMatchObject({ logged: 0, already_logged: 1, held: 0 });
      expect(await readActivities()).toEqual(logged);
    });

    it("capture of the sent message adds no second entry when capture logs before delivery", async () => {
      const reports: unknown[] = [];
      beforeReadBack = async () => reports.push(await captureSentMail());

      const answer = await postAsAuthor(await approveLive([EVENTS]));
      reports.push(await captureSentMail());

      expect(reports).toEqual([
        expect.objectContaining({ logged: 1, already_logged: 0 }),
        expect.objectContaining({ logged: 0, already_logged: 1 }),
      ]);
      expect(readRecipients(answer)[0]).toMatchObject({ state: "sent" });
      expect(readRecipients(answer)[0]).not.toHaveProperty("timeline");
      expect(await readActivities()).toEqual([await activityOf(sentMail[0])]);
    });

    it.each<[string, () => void]>([
      [
        "the message could not be read back",
        () => {
          gmailReadStatus = 500;
        },
      ],
      [
        "the entry could not be stored",
        () => {
          harness.failOn = "log_crm_activity";
        },
      ],
    ])(
      "is left to capture, and the message stays sent, when %s",
      async (_name, breakLogging) => {
        const request = await approveLive([EVENTS]);
        breakLogging();

        const answer = await postAsAuthor(request);
        const beforeCapture = await readActivities();
        const report = await captureSentMail();

        expect(readRecipients(answer)).toEqual([
          expect.objectContaining({ state: "sent", timeline: "deferred" }),
        ]);
        expect(await readAttempts()).toEqual([
          { state: "sent", failure_code: null },
        ]);
        expect(beforeCapture).toEqual([]);
        expect(report).toMatchObject({ logged: 1, already_logged: 0 });
      },
    );

    it("shows the message on the contact that the recipient was merged into", async () => {
      const request = await approveLive([EVENTS]);
      await mergeContact(EVENTS);

      await postAsAuthor(request);

      expect(await readActivities()).toEqual([
        await activityOf(sentMail[0], MERGE_WINNER),
      ]);
    });
  });

  describe("reconcile", () => {
    const reconcile = ({ draftId }: Approved, user = TEAMMATE) =>
      post({ action: "reconcile", draftId }, { user });

    beforeEach(async () => {
      clock = () => new Date();
      await putCredential(AUTHOR_INBOX, { expiresAt: FAR_FUTURE });
    });

    it("reconciles an accepted send that timed out without a second email", async () => {
      const request = await approveLive([EVENTS]);
      gmailAnswers = ["accept-then-hang"];
      holdSendTimeout();

      const sent = await postAsAuthor(request);
      const afterTimeout = await readAttempts();
      const found = await reconcile(request);
      const repeated = await reconcile(request);
      const resent = await postAsAuthor(request);

      expect(readRecipients(sent)).toEqual([
        expect.objectContaining({
          state: "reconciling",
          code: "delivery_unknown",
        }),
      ]);
      expect(afterTimeout).toEqual([
        { state: "reconciling", failure_code: "acceptance_unknown" },
      ]);
      expect(readRecipients(found)).toEqual([
        {
          contactId: 4602,
          attemptId: expect.any(Number),
          state: "sent",
          messageId: sentMail[0].id,
        },
      ]);
      expect(await readAttempts()).toEqual([
        { state: "sent", failure_code: null },
      ]);
      expect(
        [repeated, resent].map((answer) => readRecipients(answer)[0].state),
      ).toEqual(["already_sent", "already_sent"]);
      expect(gmailSends()).toHaveLength(1);
      expect(await readActivities()).toEqual([await activityOf(sentMail[0])]);
      expect(await captureSentMail()).toMatchObject({
        logged: 0,
        already_logged: 1,
      });
    });

    it.each([
      ["no sent message matches", 200, "sent_message_not_found"],
      ["Sent mail cannot be searched", 500, "search_failed"],
    ])("stays reconciling when %s", async (_name, readStatus, code) => {
      const request = await approveLive([EVENTS]);
      gmailAnswers = [500];
      await postAsAuthor(request);
      gmailReadStatus = readStatus;

      const answer = await reconcile(request);

      expect(readRecipients(answer)).toEqual([
        expect.objectContaining({ state: "reconciling", code }),
      ]);
      expect(await readAttempts()).toEqual([
        { state: "reconciling", failure_code: "acceptance_unknown" },
      ]);
      expect(gmailSends()).toHaveLength(1);
      expect(await readActivities()).toEqual([]);
    });

    const SIMILAR_EMAIL = [
      `From: ${AUTHOR_INBOX}`,
      `To: Synthetic <${EVENTS}>`,
      `Subject: ${SUBJECT}`,
      "",
      "Written by hand",
    ].join("\r\n");

    const acceptSimilarEarlier = () => {
      clock = () => new Date(Date.now() - 1000);
      acceptMessage(SIMILAR_EMAIL);
      clock = () => new Date();
    };

    it("finds its own message behind an earlier one with the same people and subject", async () => {
      const request = await approveLive([EVENTS]);
      acceptSimilarEarlier();
      gmailAnswers = ["accept-then-hang"];
      holdSendTimeout();
      await postAsAuthor(request);

      const answer = await reconcile(request);

      expect(sentMail).toHaveLength(2);
      expect(readRecipients(answer)).toEqual([
        expect.objectContaining({ state: "sent", messageId: sentMail[1].id }),
      ]);
      expect(await readActivities()).toEqual([await activityOf(sentMail[1])]);
    });

    it("stays reconciling when Sent holds only another message with the same people and subject", async () => {
      const request = await approveLive([EVENTS]);
      acceptSimilarEarlier();
      gmailAnswers = [500];
      await postAsAuthor(request);

      const answer = await reconcile(request);

      expect(sentMail).toHaveLength(1);
      expect(readRecipients(answer)).toEqual([
        expect.objectContaining({
          state: "reconciling",
          code: "sent_message_not_found",
        }),
      ]);
      expect(await readAttempts()).toEqual([
        { state: "reconciling", failure_code: "acceptance_unknown" },
      ]);
      expect(await readActivities()).toEqual([]);
    });

    it("does not take the message of a similar draft that is sent during the search", async () => {
      const unknown = await approveLive([EVENTS]);
      const delivered = await approveLive([EVENTS], AUTHOR_INBOX, {
        body: "SYNTH-BODY other",
      });
      gmailAnswers = [500, 200];
      await postAsAuthor(unknown);
      beforeSentList = async () => postAsAuthor(delivered);

      const answer = await reconcile(unknown);

      expect(sentMail).toHaveLength(1);
      expect(readRecipients(answer)[0].state).toBe("reconciling");
      expect(await readAttempts()).toEqual([
        { state: "reconciling", failure_code: "acceptance_unknown" },
        { state: "sent", failure_code: null },
      ]);
      expect(await readActivities()).toEqual([await activityOf(sentMail[0])]);
    });

    it("does not take the message of a draft whose subject differs only in outer spaces", async () => {
      const unknown = await approveLive([EVENTS], AUTHOR_INBOX, {
        subject: `${SUBJECT} `,
      });
      const delivered = await approveLive([EVENTS]);
      gmailAnswers = [200, 500];
      await postAsAuthor(delivered);
      await postAsAuthor(unknown);

      const answer = await reconcile(unknown);

      expect(sentMail).toHaveLength(1);
      expect(readRecipients(answer)[0].state).toBe("reconciling");
      expect(await readActivities()).toHaveLength(1);
    });

    it("settles two similar sends that timed out, each with its own message", async () => {
      const drafts = [await approveLive([EVENTS]), await approveLive([EVENTS])];
      for (const draft of drafts) {
        gmailAnswers = ["accept-then-hang"];
        holdSendTimeout();
        await postAsAuthor(draft);
        vi.useRealTimers();
      }

      const second = await reconcile(drafts[1]);
      const first = await reconcile(drafts[0]);

      expect(
        [first, second].map((answer) => readRecipients(answer)[0]),
      ).toEqual(
        sentMail.map(({ id }) =>
          expect.objectContaining({ state: "sent", messageId: id }),
        ),
      );
      expect(await readActivities()).toHaveLength(2);
      expect(gmailSends()).toHaveLength(2);
    });

    it("does not take the message of a similar send for its own", async () => {
      const delivered = await approveLive([EVENTS]);
      const unknown = await approveLive([EVENTS]);
      gmailAnswers = [200, 500];
      await postAsAuthor(delivered);
      await postAsAuthor(unknown);

      const answer = await reconcile(unknown);

      expect(sentMail).toHaveLength(1);
      expect(readRecipients(answer)).toEqual([
        expect.objectContaining({
          state: "reconciling",
          code: "sent_message_not_found",
        }),
      ]);
    });

    it("neither logs nor settles a found message when settling it fails", async () => {
      const request = await approveLive([EVENTS]);
      gmailAnswers = ["accept-then-hang"];
      holdSendTimeout();
      await postAsAuthor(request);
      harness.failOn = "settle_delivery_attempt";

      const failed = await reconcile(request);
      const afterFailure = await readActivities();
      harness.failOn = null;
      const retried = await reconcile(request);

      expect(readRecipients(failed)).toEqual([
        expect.objectContaining({
          state: "reconciling",
          code: "attempt_not_recorded",
        }),
      ]);
      expect(afterFailure).toEqual([]);
      expect(readRecipients(retried)[0].state).toBe("sent");
      expect(await readActivities()).toHaveLength(1);
    });

    it("searches only an inbox of the person who asks", async () => {
      const request = await approveLive([EVENTS]);
      gmailAnswers = [500];
      await postAsAuthor(request);
      gmailRequests = [];

      const answer = await reconcile(request, APPROVER);

      expect(readRecipients(answer)).toEqual([]);
      expect(gmailRequests).toEqual([]);
    });
  });

  describe("in a fixture run", () => {
    const RUN_CONTACT = 4691;
    const RUN_ADDRESS = "run-contact@example.test";
    const SHARED_CONTACT = 4692;

    const addRunContact = async (contactId: number) => {
      await query(
        "insert into public.contacts (id, first_name, fixture_run_id) values ($1, 'Synthetic', 'synthetic-run')",
        [contactId],
      );
      await query(
        "insert into public.contact_channels (contact_id, kind, value) values ($1, 'email', $2)",
        [contactId, RUN_ADDRESS],
      );
    };

    const readScopes = async (table: string) =>
      (
        await query<{ fixture_run_id: string | null }>(
          `select fixture_run_id from ${table}`,
        )
      ).map(({ fixture_run_id }) => fixture_run_id);

    const sendDirectly = async () => {
      const request = await approveLive([RUN_ADDRESS], AUTHOR_INBOX, {
        contact_id: RUN_CONTACT,
      });
      return postAsAuthor(request);
    };

    const recoverTimeout = async () => {
      clock = () => new Date();
      await putCredential(AUTHOR_INBOX, { expiresAt: FAR_FUTURE });
      const request = await approveLive([RUN_ADDRESS], AUTHOR_INBOX, {
        contact_id: RUN_CONTACT,
      });
      gmailAnswers = ["accept-then-hang"];
      holdSendTimeout();
      await postAsAuthor(request);
      return postAsAuthor({ action: "reconcile", draftId: request.draftId });
    };

    const removeRunContacts = () =>
      database.exec(`
        set session_replication_role = replica;
        delete from public.contact_channels where contact_id in (${RUN_CONTACT}, ${SHARED_CONTACT});
        delete from public.contacts where id in (${RUN_CONTACT}, ${SHARED_CONTACT});
        delete from public.crm_match_queue;
        delete from crm_private.gmail_held_participants;
        reset session_replication_role;
      `);

    beforeEach(async () => {
      await database.exec(`
        set session_replication_role = replica;
        update public.sales set fixture_run_id = 'synthetic-run'
        where user_id in ('${TEAMMATE}', '${APPROVER}');
        update public.crm_google_accounts set fixture_run_id = 'synthetic-run';
        reset session_replication_role;
      `);
      await addRunContact(RUN_CONTACT);
    });

    afterEach(removeRunContacts);

    it.each([
      ["a direct send", sendDirectly],
      ["a timeout recovery", recoverTimeout],
    ])(
      "stores the activity and the Gmail copy of %s in that run, and a replay keeps both",
      async (_name, deliver) => {
        const answer = await deliver();
        const scopes = {
          events: await readScopes("public.crm_activity_events"),
          copies: await readScopes("crm_private.gmail_message_copies"),
        };
        await addRunContact(SHARED_CONTACT);
        const report = await captureSentMail(holdForReview, TEAMMATE);

        expect(readRecipients(answer)[0].state).toBe("sent");
        expect(scopes).toEqual({
          events: ["synthetic-run"],
          copies: ["synthetic-run"],
        });
        expect(report).toMatchObject({ logged: 0, already_logged: 1, held: 0 });
        expect(await readActivities()).toEqual([
          await activityOf(sentMail[0], RUN_CONTACT),
        ]);
        expect(
          await readScopes("crm_private.gmail_message_copies"),
        ).toHaveLength(1);
      },
    );

    it("leaves the message to capture when the sender is disabled before it is logged", async () => {
      beforeReadBack = () =>
        query("update public.sales set disabled = true where user_id = $1", [
          TEAMMATE,
        ]);

      const answer = await sendDirectly();

      expect(readRecipients(answer)[0].state).toBe("sent");
      expect(await readActivities()).toEqual([]);
      expect(await readScopes("crm_private.gmail_message_copies")).toEqual([]);
    });
  });

  it("sends live to a signed contact ID", async () => {
    const contactId = -91;
    const address = "signed@example.test";
    await query(
      "insert into public.contacts (id, first_name) overriding system value values ($1, 'Synthetic')",
      [contactId],
    );
    await query(
      "insert into public.contact_channels (contact_id, kind, value) values ($1, 'email', $2)",
      [contactId, address],
    );
    const draft = await prepare(
      [recipient(address, { contact_id: contactId })],
      "email",
      await toAccountId(AUTHOR_INBOX),
    );
    await decide(draft, "approved");

    const answer = await postAsAuthor({
      ...draft,
      from: AUTHOR_INBOX,
      to: [address],
    });

    expect(readRecipients(answer)).toEqual([
      expect.objectContaining({ contactId, state: "sent" }),
    ]);
    expect(
      await query("select contact_id, state from public.crm_delivery_attempts"),
    ).toEqual([{ contact_id: contactId, state: "sent" }]);
    expect(await readActivities()).toEqual([
      await activityOf(sentMail[0], contactId),
    ]);
  });

  it.each([
    ["an attribution", "On\u00a0Tue, Example wrote:"],
    ["a quoted line", "Hello\n\u00a0> Synthetic quote"],
  ])(
    "refuses a draft with a Unicode-spaced reply marker before delivery: %s",
    async (_name, body) => {
      const senderAccountId = await toAccountId(AUTHOR_INBOX);

      const draft = prepare(
        [recipient(EVENTS, { body })],
        "email",
        senderAccountId,
      );

      await expect(draft).rejects.toMatchObject({
        hint: "crm_draft_invalid",
      });
      expect(await query("select id from public.crm_outreach_drafts")).toEqual(
        [],
      );
      expect(gmailRequests).toEqual([]);
    },
  );
});
