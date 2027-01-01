// @vitest-environment node
import type { PGlite } from "@electric-sql/pglite";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { GOOGLE_READ_SCOPES, toAccountId } from "../_shared/googleConsent.ts";
import { createTestDatabase } from "../mcp/testDatabase.ts";
import { installTestVault } from "./testVault.ts";

const RILEY = "00000000-0000-4000-8000-000000000001";
const SAM = "00000000-0000-4000-8000-000000000002";
const AGENT = "00000000-0000-4000-8000-000000000003";
const ACTOR_AGENT = "00000000-0000-4000-8000-000000000004";
const RUN = "synthetic-run";
const RILEY_EMAIL = "riley@example.test";
const SAM_EMAIL = "sam@example.test";
const CONNECTED_AT = "2026-01-02T03:04:05.000Z";
const SCOPES = [...GOOGLE_READ_SCOPES];
const SUBJECT = "synthetic-subject";

const TOKEN_LIKE = {
  "access token": "ya29.synthetic_access-token",
  "refresh token": "1//0synthetic-refresh-token",
  "authorization code": "4/0Asynthetic-code",
  "signed token": "eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4In0.synthetic",
  "consent state": "5f".repeat(32),
};

type Row = Record<string, unknown>;
type Account = {
  id?: string;
  email?: string;
  owner?: number;
  capabilities?: (string | null)[] | null;
  status?: string | null;
  connectedAt?: string | null;
  disconnectedAt?: string | null;
};

let database: PGlite;
let riley: number;
let sam: number;

const query = async (sql: string, params: unknown[] = []) =>
  (await database.query<Row>(sql, params)).rows;

const errorOf = (work: Promise<unknown>) =>
  work.then(
    () => "no error",
    ({ code, hint, message, detail }) => ({ code, hint, message, detail }),
  );

const attempt = async (sql: string, params: unknown[] = []) => {
  await database.exec("savepoint attempt");
  const error = await errorOf(query(sql, params));
  await database.exec("rollback to savepoint attempt");
  return error;
};

const asRole = async <T>(role: string, work: () => Promise<T>) => {
  await database.exec(`set local role ${role}`);
  const result = await work();
  await database.exec("reset role");
  return result;
};

const salesIdOf = async (userId: string) =>
  Number(
    (await query("select id from public.sales where user_id = $1", [userId]))[0]
      .id,
  );

const valuesOf = async ({
  email = RILEY_EMAIL,
  id,
  owner = riley,
  capabilities = SCOPES,
  status = "connected",
  connectedAt = CONNECTED_AT,
  disconnectedAt = null,
}: Account) => [
  id ?? (await toAccountId(email)),
  email,
  owner,
  capabilities,
  status,
  connectedAt,
  disconnectedAt,
];

const RECORD =
  "select * from crm_private.record_google_account($1, $2, $3, $4, $5, $6, $7)";
const INSERT = `insert into public.crm_google_accounts
  (account_id, account_email, owner_sales_id, capabilities, status, connected_at, disconnected_at)
  values ($1, $2, $3, $4, $5, $6, $7)`;

const record = async (account: Account = {}) =>
  (await query(RECORD, await valuesOf(account)))[0];

const refusalOf = async (account: Account) =>
  attempt(RECORD, await valuesOf(account));

const readAccount = async (email: string) =>
  (
    await query(
      "select * from public.crm_google_accounts where account_email = $1",
      [email],
    )
  )[0];

const putSecret = (name: string, value: string) =>
  query("select vault.create_secret($1, $2)", [value, name]);

const readSecrets = async () =>
  Object.fromEntries(
    (
      await query("select name, decrypted_secret from vault.decrypted_secrets")
    ).map(({ name, decrypted_secret }) => [name, decrypted_secret]),
  );

const putState = (name: string, userId: string, email: string) =>
  putSecret(
    `crm_google_state:${name}`,
    JSON.stringify({ initiatedByUserId: userId, accountEmail: email }),
  );

const ownerOf = async (email: string, userId: string) => ({
  accountId: await toAccountId(email),
  accountEmail: email,
  connectedByUserId: userId,
  connectedAt: CONNECTED_AT,
});

const connect = async (email: string, owner: number, userId: string) => {
  const accountId = await toAccountId(email);
  await record({ email, owner });
  await putSecret(
    `crm_google_connection:${accountId}`,
    JSON.stringify({
      ...(await ownerOf(email, userId)),
      status: "connected",
      providerSubject: SUBJECT,
      credentialRef: `ref-${email}`,
      scopes: SCOPES,
    }),
  );
  await putSecret(`crm_google_credential:ref-${email}`, "{}");
  return `crm_google_connection:${accountId}`;
};

const disable = (userId: string) =>
  asRole("service_role", () =>
    query("update public.sales set disabled = true where user_id = $1", [
      userId,
    ]),
  );

beforeAll(async () => {
  database = await createTestDatabase();
  await installTestVault(database);
  await query(
    `insert into auth.users (id, email, is_sso_user, raw_app_meta_data) values
      ($1, $2, true, '{}'), ($3, $4, true, '{}'),
      ($5, 'agent@example.test', true, '{"crm_role": "agent"}'),
      ($6, 'actor@example.test', true, '{"actor_type": "agent"}')`,
    [RILEY, RILEY_EMAIL, SAM, SAM_EMAIL, AGENT, ACTOR_AGENT],
  );
  riley = await salesIdOf(RILEY);
  sam = await salesIdOf(SAM);
  await putSecret("unrelated_secret", "not json");
}, 120_000);

afterAll(() => database?.close());

beforeEach(() => database.exec("begin"));
afterEach(() => database.exec("rollback"));

describe("crm_google_accounts", () => {
  it("holds only the registry columns", async () => {
    const columns = await query(
      `select column_name, data_type from information_schema.columns
       where table_schema = 'public' and table_name = 'crm_google_accounts'
       order by ordinal_position`,
    );

    expect(
      columns.map(({ column_name, data_type }) => [column_name, data_type]),
    ).toEqual([
      ["account_id", "text"],
      ["account_email", "text"],
      ["owner_sales_id", "bigint"],
      ["capabilities", "ARRAY"],
      ["status", "text"],
      ["connected_at", "timestamp with time zone"],
      ["disconnected_at", "timestamp with time zone"],
      ["updated_at", "timestamp with time zone"],
      ["fixture_run_id", "text"],
    ]);
  });

  it.each(Object.entries(TOKEN_LIKE))(
    "rejects token-like values: %s",
    async (_kind, secret) => {
      const misplaced: Account[] = [
        { id: secret },
        { email: secret },
        { email: secret, id: await toAccountId(RILEY_EMAIL) },
        { capabilities: [secret] },
        { capabilities: [`${SCOPES[0]}?code=${secret}`] },
        { status: secret },
      ];

      for (const account of misplaced) {
        const values = await valuesOf(account);

        expect(await attempt(INSERT, values)).toMatchObject({ code: "23514" });
        const refusal = await attempt(RECORD, values);
        expect(refusal).toMatchObject({
          code: "22023",
          hint: "crm_google_account_invalid",
        });
        expect(JSON.stringify(refusal)).not.toContain(secret);
      }
    },
  );

  it.each<[string, Account]>([
    ["an address in upper case", { email: "Riley@example.test" }],
    ["a connection without capabilities", { capabilities: [] }],
    ["repeated capabilities", { capabilities: [SCOPES[0], SCOPES[0]] }],
    ["an empty capability entry", { capabilities: [SCOPES[0], null] }],
    ["missing capabilities", { capabilities: null }],
    ["a missing status", { status: null }],
    ["a missing connected time", { connectedAt: null }],
    [
      "a disconnected account that keeps capabilities",
      { status: "disconnected", disconnectedAt: CONNECTED_AT },
    ],
    [
      "a disconnected account without its time",
      { status: "disconnected", capabilities: [] },
    ],
  ])("rejects %s without repeating the row", async (_case, account) => {
    const refusal = await refusalOf(account);

    expect(refusal).toMatchObject({
      code: "22023",
      hint: "crm_google_account_invalid",
    });
    expect(JSON.stringify(refusal)).not.toContain("example.test");
  });

  it.each(["anon", "authenticated", "service_role"])(
    "API roles cannot read or write it: %s",
    async (role) => {
      await record();
      const values = await valuesOf({ email: SAM_EMAIL, owner: sam });

      const errors = await asRole(role, async () => [
        await attempt("select * from public.crm_google_accounts"),
        await attempt(INSERT, values),
        await attempt(
          "update public.crm_google_accounts set status = 'connected'",
        ),
        await attempt("delete from public.crm_google_accounts"),
        await attempt("truncate public.crm_google_accounts"),
        await attempt(RECORD, values),
      ]);

      for (const error of errors)
        expect(error).toMatchObject({ code: "42501" });
      expect(await readAccount(RILEY_EMAIL)).toMatchObject({
        status: "connected",
      });
    },
  );

  it("lets only the service role read the run marker and no other column", async () => {
    const readable = await query(
      `select role, attribute.attname as name
       from unnest(array['anon', 'authenticated', 'service_role']) as role
       cross join pg_catalog.pg_attribute as attribute
       where attribute.attrelid = 'public.crm_google_accounts'::regclass
         and attribute.attnum > 0
         and has_column_privilege(role, attribute.attrelid, attribute.attnum, 'select')`,
    );

    expect(readable).toEqual([
      { role: "service_role", name: "fixture_run_id" },
    ]);
  });

  it("goes away with its owner's sales row", async () => {
    await record();

    await asRole("service_role", () =>
      query("delete from public.sales where id = $1", [riley]),
    );

    expect(await readAccount(RILEY_EMAIL)).toBeUndefined();
  });
});

describe("record_google_account", () => {
  it("keeps one row per address and takes the run from its owner", async () => {
    await query("insert into public.fixture_runs (run_id) values ($1)", [RUN]);
    await database.exec("set local session_replication_role = replica");
    await query("update public.sales set fixture_run_id = $1 where id = $2", [
      RUN,
      riley,
    ]);
    await database.exec("set local session_replication_role = origin");

    await record({ status: "reconnect_needed", capabilities: [] });
    await record();

    expect(await query("select * from public.crm_google_accounts")).toEqual([
      expect.objectContaining({
        account_id: await toAccountId(RILEY_EMAIL),
        account_email: RILEY_EMAIL,
        capabilities: SCOPES,
        status: "connected",
        fixture_run_id: RUN,
      }),
    ]);
  });

  it("refuses another person until the first disconnects", async () => {
    await record();
    const ownedElsewhere = {
      code: "23505",
      hint: "crm_google_account_owned_elsewhere",
    };

    expect(await refusalOf({ owner: sam })).toMatchObject(ownedElsewhere);
    await record({ status: "reconnect_needed", capabilities: [] });
    expect(await refusalOf({ owner: sam })).toMatchObject(ownedElsewhere);
    await record({
      status: "disconnected",
      capabilities: [],
      disconnectedAt: CONNECTED_AT,
    });
    await record({ owner: sam });

    expect(await readAccount(RILEY_EMAIL)).toMatchObject({
      owner_sales_id: sam,
      status: "connected",
      disconnected_at: null,
    });
  });

  it("a bind after the owner is disabled is refused", async () => {
    await disable(RILEY);
    const owners = [
      riley,
      await salesIdOf(AGENT),
      await salesIdOf(ACTOR_AGENT),
      -1,
    ];

    for (const owner of owners) {
      expect(await refusalOf({ owner })).toMatchObject({
        code: "42501",
        hint: "crm_google_owner_inactive",
      });
    }
    expect(await readAccount(RILEY_EMAIL)).toBeUndefined();
  });
});

describe("disabling a member", () => {
  it("disabling the owner disconnects their account in Vault and the registry", async () => {
    const rileyConnection = await connect(RILEY_EMAIL, riley, RILEY);
    const samConnection = await connect(SAM_EMAIL, sam, SAM);
    await putState("started-by-riley", RILEY, "other@example.test");
    await putState("for-rileys-account", SAM, RILEY_EMAIL);
    await putState("sams-own", SAM, SAM_EMAIL);
    const before = await readSecrets();
    const samBefore = await readAccount(SAM_EMAIL);

    await disable(RILEY);

    const { [rileyConnection]: stored, ...others } = await readSecrets();
    const account = await readAccount(RILEY_EMAIL);
    expect(JSON.parse(String(stored))).toEqual({
      ...(await ownerOf(RILEY_EMAIL, RILEY)),
      status: "disconnected",
      disconnectedAt: (account.disconnected_at as Date).toISOString(),
    });
    expect(account).toMatchObject({ status: "disconnected", capabilities: [] });
    expect(others).toEqual({
      unrelated_secret: before.unrelated_secret,
      [samConnection]: before[samConnection],
      [`crm_google_credential:ref-${SAM_EMAIL}`]: "{}",
      "crm_google_state:sams-own": before["crm_google_state:sams-own"],
    });
    expect(await readAccount(SAM_EMAIL)).toEqual(samBefore);
  });

  it("disconnects an account that waits for a reconnect", async () => {
    await record({ status: "reconnect_needed", capabilities: [] });
    const name = `crm_google_connection:${await toAccountId(RILEY_EMAIL)}`;
    const owner = await ownerOf(RILEY_EMAIL, RILEY);
    await putSecret(
      name,
      JSON.stringify({
        ...owner,
        status: "reconnect_needed",
        providerSubject: SUBJECT,
        reconnectReason: "provider_revoked",
      }),
    );

    await disable(RILEY);

    expect(JSON.parse(String((await readSecrets())[name]))).toEqual({
      ...owner,
      status: "disconnected",
      disconnectedAt: expect.any(String),
    });
    expect(await readAccount(RILEY_EMAIL)).toMatchObject({
      status: "disconnected",
    });
  });

  it("drops a pending request of a member with no account yet", async () => {
    await putState("started-by-riley", RILEY, RILEY_EMAIL);

    await disable(RILEY);

    expect(Object.keys(await readSecrets())).not.toContain(
      "crm_google_state:started-by-riley",
    );
  });
});
