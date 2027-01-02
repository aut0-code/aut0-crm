// @vitest-environment node
import type { PGlite } from "@electric-sql/pglite";
import {
  GOOGLE_READ_SCOPES,
  toAccountId,
  type GoogleOAuthProvider,
} from "../_shared/googleConsent.ts";
import { createTestDatabase } from "../mcp/testDatabase.ts";
import type * as GoogleConnect from "./index.ts";
import { createTestGoogleProvider } from "./testProvider.ts";
import { installTestVault } from "./testVault.ts";

const BIGINT_OID = 20;

const harness = vi.hoisted(() => ({
  database: undefined as PGlite | undefined,
}));

vi.mock("../_shared/db.ts", () => ({
  db: {
    transaction: () => ({
      execute: (work: (trx: unknown) => Promise<unknown>) =>
        harness.database!.transaction((tx) => work(tx)),
    }),
  },
}));
vi.mock("../_vendor/esm/kysely.js", () => ({
  sql: (strings: TemplateStringsArray, ...values: unknown[]) => ({
    execute: (trx: Pick<PGlite, "query">) =>
      // The deployed Postgres driver decodes every bigint as a BigInt.
      trx.query(
        strings.reduce((text, part, index) => `${text}$${index}${part}`),
        values,
        { parsers: { [BIGINT_OID]: BigInt } },
      ),
  }),
}));
vi.mock("../_shared/authentication.ts", async () => {
  const { createMembershipLookup, respondWithPrincipal } =
    await import("../_shared/principal.ts");
  type Action = Parameters<typeof respondWithPrincipal>[2];
  type Next = (req: Request, extra?: unknown) => Promise<Response>;
  const readRow = async (text: string, userId: string) => {
    const { rows } = await harness.database!.query<{ value: never }>(text, [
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
        `select jsonb_build_object('app_metadata', raw_app_meta_data) as value
         from auth.users where id = $1`,
        userId,
      ),
  });
  return {
    AuthMiddleware: (req: Request, next: Next) => next(req),
    UserMiddleware: (req: Request, next: Next) =>
      next(req, { id: req.headers.get("x-test-user") }),
    PrincipalMiddleware:
      (action: Action) => (req: Request, user: { id: string }, next: Next) =>
        respondWithPrincipal(
          { userId: user.id, client: "web" },
          lookup,
          action,
          (principal) => next(req, principal),
        ),
  };
});

const RILEY = "00000000-0000-4000-8000-000000009021";
const SAM = "00000000-0000-4000-8000-000000009022";
const APPROVER = "00000000-0000-4000-8000-000000009023";
const ADMIN = "00000000-0000-4000-8000-000000009024";
const AGENT = "00000000-0000-4000-8000-000000009025";
const LEAVER = "00000000-0000-4000-8000-000000009026";

const RILEY_EMAIL = "riley@example.invalid";
const RILEY_ALIAS = "Riley.Alias@example.invalid";
const SAM_EMAIL = "sam@example.invalid";
const SHARED = "shared@example.invalid";
const OUTSIDE = "riley@outside.example.test";
const AGENT_EMAIL = "agent@example.invalid";
const LEAVER_EMAIL = "leaver@example.invalid";
const DESIGNATED = "sales@example.invalid";

const MEMBERS = [
  {
    id: RILEY,
    email: RILEY_EMAIL,
    secondary: [RILEY_ALIAS, SHARED, OUTSIDE],
  },
  { id: SAM, email: SAM_EMAIL, secondary: [SHARED] },
  {
    id: APPROVER,
    email: "approver@example.invalid",
    metadata: { crm_role: "approver" },
  },
  { id: ADMIN, email: "admin@example.invalid", administrator: true },
  {
    id: AGENT,
    email: AGENT_EMAIL,
    metadata: {
      crm_role: "agent",
      crm_agent_id: "synthetic-agent",
      crm_scopes: ["crm:read", "crm:edit"],
    },
  },
  { id: LEAVER, email: LEAVER_EMAIL },
];

const REDIRECT = "http://127.0.0.1:5175/#/settings";
const SCOPES = [...GOOGLE_READ_SCOPES];
const NOW = new Date("2026-12-28T10:00:00.000Z");
const ENV = {
  GOOGLE_CONNECT_MODE: "test",
  GOOGLE_ALLOWED_DOMAINS: " Example.invalid ",
  GOOGLE_DESIGNATED_ACCOUNTS: DESIGNATED,
  GOOGLE_ALLOWED_REDIRECT_URIS: REDIRECT,
  GOOGLE_OAUTH_CLIENT_ID: "synthetic-local-client",
  GOOGLE_OAUTH_AUTH_URL:
    "http://127.0.0.1:54341/functions/v1/google-connect/simulated-consent",
};

type Row = Record<string, unknown>;

const simulated = createTestGoogleProvider(() => NOW);
const provider = {
  exchangeCode: vi.fn(simulated.exchangeCode),
  refreshGrant: vi.fn(simulated.refreshGrant),
  revokeGrant: vi.fn(simulated.revokeGrant),
  readWithGrant: vi.fn(simulated.readWithGrant),
  mintScopedAccessToken: vi.fn(simulated.mintScopedAccessToken),
} satisfies GoogleOAuthProvider;

let database: PGlite;
let env: Record<string, string>;
let google: typeof GoogleConnect;
let serve: (req: Request) => Promise<Response>;

const query = async (text: string, values: unknown[] = []) =>
  (await database.query<Row>(text, values)).rows;

const setMetadata = (userId: string, metadata: Row) =>
  query("update auth.users set raw_app_meta_data = $2 where id = $1", [
    userId,
    metadata,
  ]);

const salesIdOf = async (userId: string) =>
  Number(
    (await query("select id from public.sales where user_id = $1", [userId]))[0]
      .id,
  );

const send = async (user: string, body?: Record<string, string>) => {
  const response = await serve(
    new Request("http://localhost/functions/v1/google-connect", {
      method: body ? "POST" : "GET",
      headers: { "x-test-user": user },
      body: body && JSON.stringify(body),
    }),
  );
  return { status: response.status, body: await response.json() };
};

const start = (user: string, accountEmail: string) =>
  send(user, { action: "start", accountEmail, redirectUri: REDIRECT });

const consent = async (user: string, accountEmail: string) => {
  const { body } = await start(user, accountEmail);
  const page = await serve(new Request(body.data.authorizationUrl));
  const { searchParams } = new URL(page.headers.get("location")!);
  return {
    action: "callback",
    state: searchParams.get("state")!,
    code: searchParams.get("code")!,
  };
};

const connect = async (user: string, accountEmail: string) => {
  const reply = await send(user, await consent(user, accountEmail));
  expect(reply.status).toBe(200);
};

const verifyRead = (user: string, accountEmail: string) =>
  send(user, { action: "verify_read", accountEmail });

const disconnect = (user: string, accountEmail: string) =>
  send(user, { action: "disconnect", accountEmail });

const refusalOf = async (reply: ReturnType<typeof send>) => {
  const { status, body } = await reply;
  return `${status} ${body.code}`;
};

const readSecrets = (kind = "") =>
  query(
    `select name, decrypted_secret as value from vault.decrypted_secrets
     where starts_with(name, $1) order by name`,
    [`crm_google_${kind}`],
  );

const readAccounts = () =>
  query("select * from public.crm_google_accounts order by account_email");

const readConnection = async (accountEmail: string) => {
  const name = `crm_google_connection:${await toAccountId(accountEmail)}`;
  const [secret] = await readSecrets(name.slice("crm_google_".length));
  return secret && JSON.parse(String(secret.value));
};

const listed = async (user: string, accountEmail: string) => {
  const { body } = await send(user);
  return body.data.connections.find(
    (connection: Row) => connection.accountEmail === accountEmail,
  );
};

const expectNothingStored = async () => {
  expect(await readSecrets()).toEqual([]);
  expect(await readAccounts()).toEqual([]);
};

beforeAll(async () => {
  database = await createTestDatabase();
  harness.database = database;
  await installTestVault(database);
  vi.stubGlobal("Deno", { env: { get: () => undefined }, serve: () => {} });
  google = await import("./index.ts");
  serve = google.createGoogleConnectHandler({
    getEnv: (name) => env[name],
    store: google.createVaultConsentStore(),
    providers: { disabled: provider, test: provider, live: provider },
    now: () => NOW,
  });
  for (const { id, email, metadata = {} } of MEMBERS) {
    await query(
      `insert into auth.users (id, email, is_sso_user, raw_user_meta_data, raw_app_meta_data)
       values ($1, $2, true, '{}', $3)`,
      [id, email, metadata],
    );
  }
}, 120_000);

afterAll(() => database?.close());

beforeEach(async () => {
  env = { ...ENV };
  vi.clearAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  await database.exec(
    "delete from vault.secrets; delete from public.crm_google_accounts;",
  );
  for (const member of MEMBERS) {
    const { id, email, administrator = false, secondary = [] } = member;
    await setMetadata(id, member.metadata ?? {});
    await query(
      `update public.sales
       set first_name = $2, last_name = 'Synthetic', email = $3,
         administrator = $4, secondary_emails = $5, disabled = false
       where user_id = $1`,
      [id, email.split("@")[0], email, administrator, secondary],
    );
  }
});

describe("connecting your own account", () => {
  it("a teammate connects and disconnects their own synthetic account", async () => {
    const alias = RILEY_ALIAS.toLowerCase();

    for (const email of [RILEY_EMAIL, alias]) {
      await connect(RILEY, email);

      expect(await readConnection(email)).toMatchObject({
        status: "connected",
        accountEmail: email,
      });
      expect((await verifyRead(RILEY, email)).status).toBe(200);
    }

    const connected = await readAccounts();
    const owned = { owner_sales_id: await salesIdOf(RILEY) };
    expect(connected).toEqual(
      [alias, RILEY_EMAIL].map((account_email) =>
        expect.objectContaining({
          ...owned,
          account_email,
          status: "connected",
          capabilities: SCOPES,
          connected_at: NOW,
        }),
      ),
    );
    expect(JSON.stringify(connected)).not.toContain("SYNTH-TEST");
    expect(await readSecrets("credential:")).toHaveLength(2);

    for (const email of [RILEY_EMAIL, alias]) {
      const reply = await disconnect(RILEY, email);

      expect(reply.body.data.providerRevocation).toBe("confirmed");
      expect(await readConnection(email)).toMatchObject({
        status: "disconnected",
      });
    }
    expect(await readAccounts()).toEqual(
      [alias, RILEY_EMAIL].map((account_email) =>
        expect.objectContaining({
          ...owned,
          account_email,
          status: "disconnected",
          capabilities: [],
        }),
      ),
    );
    expect(await readSecrets("credential:")).toEqual([]);
  });

  it("refuses a colleague's address, an address outside the allowed domains and an agent session, and stores nothing", async () => {
    const refusals = [
      await refusalOf(start(RILEY, SAM_EMAIL)),
      await refusalOf(start(RILEY, OUTSIDE)),
      await refusalOf(start(AGENT, AGENT_EMAIL)),
      await refusalOf(start(APPROVER, SAM_EMAIL)),
    ];

    expect(refusals).toEqual([
      "403 account_not_designated",
      "403 account_not_designated",
      "403 approval_forbidden",
      "403 account_not_designated",
    ]);
    await expectNothingStored();
    expect(provider.exchangeCode).not.toHaveBeenCalled();
  });

  it.each([
    ["only the actor type", { actor_type: "agent" }],
    [
      "the actor type beside an approver role",
      { crm_role: "approver", actor_type: "agent" },
    ],
  ])(
    "refuses an agent session marked by %s on every action and stores nothing",
    async (_case, metadata) => {
      await setMetadata(AGENT, {});
      const pending = await consent(AGENT, AGENT_EMAIL);
      await connect(APPROVER, DESIGNATED);
      await setMetadata(AGENT, metadata);
      const before = [await readSecrets(), await readAccounts()];
      vi.clearAllMocks();

      const replies = [
        await start(AGENT, AGENT_EMAIL),
        await start(AGENT, DESIGNATED),
        await send(AGENT, pending),
        await verifyRead(AGENT, AGENT_EMAIL),
        await disconnect(AGENT, DESIGNATED),
        await send(AGENT),
      ];

      expect(replies.map(({ status }) => status)).toEqual(Array(6).fill(403));
      expect([await readSecrets(), await readAccounts()]).toEqual(before);
      expect(provider.exchangeCode).not.toHaveBeenCalled();
      expect(provider.revokeGrant).not.toHaveBeenCalled();
    },
  );

  it("refuses a second person until the first disconnects", async () => {
    const early = await consent(SAM, SHARED);
    await connect(RILEY, SHARED);
    const before = [await readSecrets("c"), await readAccounts()];
    provider.exchangeCode.mockClear();

    const refusals = [
      await refusalOf(start(SAM, SHARED)),
      await refusalOf(send(SAM, early)),
      await refusalOf(verifyRead(SAM, SHARED)),
      await refusalOf(disconnect(SAM, SHARED)),
    ];

    expect(refusals).toEqual([
      "409 account_owned_elsewhere",
      "409 account_owned_elsewhere",
      "409 account_owned_elsewhere",
      "403 approval_forbidden",
    ]);
    expect([await readSecrets("c"), await readAccounts()]).toEqual(before);
    expect(provider.exchangeCode).not.toHaveBeenCalled();

    await disconnect(RILEY, SHARED);
    await connect(SAM, SHARED);

    expect(await readAccounts()).toEqual([
      expect.objectContaining({
        account_email: SHARED,
        owner_sales_id: await salesIdOf(SAM),
        status: "connected",
      }),
    ]);
  });

  it("revokes the grant when someone else connects during the code exchange", async () => {
    const late = await consent(SAM, SHARED);
    provider.exchangeCode.mockImplementationOnce(async (input) => {
      await connect(RILEY, SHARED);
      return simulated.exchangeCode(input);
    });

    const refusal = await refusalOf(send(SAM, late));

    expect(refusal).toBe("409 account_owned_elsewhere");
    expect(provider.revokeGrant).toHaveBeenCalledTimes(1);
    expect(await readSecrets("credential:")).toHaveLength(1);
    expect(await listed(RILEY, SHARED)).toMatchObject({
      status: "connected",
      isOwn: true,
    });
  });

  it("halts a connection and its reads once the address is no longer theirs", async () => {
    await connect(RILEY, RILEY_EMAIL);
    const pending = await consent(RILEY, SHARED);
    provider.exchangeCode.mockClear();
    await query(
      `update public.sales set email = 'renamed@example.invalid', secondary_emails = '[]'
       where user_id = $1`,
      [RILEY],
    );

    const refusals = [
      await refusalOf(send(RILEY, pending)),
      await refusalOf(verifyRead(RILEY, RILEY_EMAIL)),
    ];

    expect(refusals).toEqual([
      "403 account_not_designated",
      "403 account_not_designated",
    ]);
    expect(provider.exchangeCode).not.toHaveBeenCalled();
    expect(provider.readWithGrant).not.toHaveBeenCalled();
    expect((await disconnect(RILEY, RILEY_EMAIL)).status).toBe(200);
  });

  it("a callback finished by another signed-in person is refused and leaves no token in Vault", async () => {
    const started = await consent(RILEY, SHARED);

    const refusal = await refusalOf(send(SAM, started));

    expect(refusal).toBe("403 state_actor_mismatch");
    expect(await readSecrets("credential:")).toEqual([]);
    expect(await readSecrets("connection:")).toEqual([]);
    expect(await readAccounts()).toEqual([]);
    expect(provider.exchangeCode).not.toHaveBeenCalled();
  });

  it.each([
    ["a domain that is not synthetic", "example.test"],
    ["an address instead of a domain", RILEY_EMAIL],
    ["no domain and no designated account", ""],
  ])("fails closed with %s", async (_case, domains) => {
    env.GOOGLE_ALLOWED_DOMAINS = domains;
    env.GOOGLE_DESIGNATED_ACCOUNTS = "";

    const refusal = await refusalOf(start(RILEY, RILEY_EMAIL));

    expect(refusal).toBe("503 config_invalid");
    await expectNothingStored();
  });
});

describe("someone else's account", () => {
  it.each([
    ["approver", APPROVER],
    ["administrator", ADMIN],
  ])(
    "an approver or administrator can disconnect someone else's account and nothing more: %s",
    async (_role, user) => {
      await connect(RILEY, RILEY_EMAIL);
      const pending = await consent(RILEY, RILEY_EMAIL);
      provider.exchangeCode.mockClear();

      const refusals = [
        await refusalOf(start(user, RILEY_EMAIL)),
        await refusalOf(send(user, pending)),
        await refusalOf(verifyRead(user, RILEY_EMAIL)),
        await refusalOf(disconnect(SAM, RILEY_EMAIL)),
        await refusalOf(disconnect(AGENT, RILEY_EMAIL)),
      ];

      expect(refusals).toEqual([
        "403 account_not_designated",
        "403 state_actor_mismatch",
        "403 account_not_designated",
        "403 approval_forbidden",
        "403 approval_forbidden",
      ]);
      expect(provider.exchangeCode).not.toHaveBeenCalled();
      expect(provider.readWithGrant).not.toHaveBeenCalled();
      expect(await readConnection(RILEY_EMAIL)).toMatchObject({
        status: "connected",
      });

      const reply = await disconnect(user, RILEY_EMAIL);

      expect(reply.body.data.providerRevocation).toBe("confirmed");
      expect(await readSecrets("credential:")).toEqual([]);
      expect(await readAccounts()).toEqual([
        expect.objectContaining({
          owner_sales_id: await salesIdOf(RILEY),
          status: "disconnected",
        }),
      ]);
    },
  );

  it("lists others' accounts without their private fields", async () => {
    await connect(RILEY, RILEY_EMAIL);
    const shared = {
      accountId: await toAccountId(RILEY_EMAIL),
      accountEmail: RILEY_EMAIL,
      ownerName: "riley Synthetic",
      scopes: SCOPES,
      status: "connected",
      disconnectedAt: null,
      reconnectReason: null,
      isDesignated: false,
    };

    expect(await listed(RILEY, RILEY_EMAIL)).toEqual({
      ...shared,
      connectedAt: NOW.toISOString(),
      isOwn: true,
    });
    for (const user of [SAM, APPROVER, ADMIN]) {
      expect(await listed(user, RILEY_EMAIL)).toEqual({
        ...shared,
        connectedAt: null,
        isOwn: false,
      });
    }

    await disconnect(RILEY, RILEY_EMAIL);

    expect(await listed(RILEY, RILEY_EMAIL)).toMatchObject({
      status: "disconnected",
      disconnectedAt: NOW.toISOString(),
    });
    expect(await listed(SAM, RILEY_EMAIL)).toMatchObject({
      status: "disconnected",
      disconnectedAt: null,
    });
  });

  it("a disabled teammate's account reads as disconnected to sync and delivery", async () => {
    await connect(RILEY, RILEY_EMAIL);

    await database.transaction(async (tx) => {
      await tx.exec("set local role service_role");
      await tx.query(
        "update public.sales set disabled = true where user_id = $1",
        [RILEY],
      );
    });

    const connection = await readConnection(RILEY_EMAIL);
    expect(connection.status).toBe("disconnected");
    expect(connection).not.toHaveProperty("credentialRef");
    expect(await readSecrets("credential:")).toEqual([]);
    expect(await readAccounts()).toEqual([
      expect.objectContaining({
        account_email: RILEY_EMAIL,
        status: "disconnected",
        capabilities: [],
      }),
    ]);
    expect(await listed(SAM, RILEY_EMAIL)).toMatchObject({
      status: "disconnected",
      scopes: [],
    });
    expect(await refusalOf(verifyRead(RILEY, RILEY_EMAIL))).toBe(
      "403 membership_revoked",
    );
  });

  it("an approver can still remove the grant of a member who was deleted", async () => {
    await connect(LEAVER, LEAVER_EMAIL);
    await query("delete from public.sales where user_id = $1", [LEAVER]);

    const reply = await disconnect(APPROVER, LEAVER_EMAIL);

    expect(reply.status).toBe(200);
    expect(await readSecrets("credential:")).toEqual([]);
    expect(await readAccounts()).toEqual([]);
  });
});
