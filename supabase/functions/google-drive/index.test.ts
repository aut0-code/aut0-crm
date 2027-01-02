// @vitest-environment node
import type { PGlite } from "@electric-sql/pglite";
import {
  disconnectConnection,
  GOOGLE_CAPABILITIES,
  GOOGLE_READ_SCOPES,
  toAccountId,
  type GoogleConsentDeps,
  type GoogleConsentStore,
} from "../_shared/googleConsent.ts";
import { createTestGoogleProvider } from "../google-connect/testProvider.ts";
import { installTestVault } from "../google-connect/testVault.ts";
import { createTestDatabase } from "../mcp/testDatabase.ts";
import type * as GoogleDrive from "./index.ts";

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

const RILEY = "00000000-0000-4000-8000-000000009031";
const SAM = "00000000-0000-4000-8000-000000009032";
const APPROVER = "00000000-0000-4000-8000-000000009033";
const AGENT = "00000000-0000-4000-8000-000000009034";

const RILEY_EMAIL = "riley@example.invalid";
const SAM_EMAIL = "sam@example.invalid";
const SHARED = "shared@example.invalid";
const DESIGNATED = "sales@example.invalid";

const MEMBERS = [
  { id: RILEY, email: RILEY_EMAIL, secondary: [SHARED] },
  { id: SAM, email: SAM_EMAIL, secondary: [SHARED] },
  {
    id: APPROVER,
    email: "approver@example.invalid",
    metadata: { crm_role: "approver" },
  },
  {
    id: AGENT,
    email: "agent@example.invalid",
    metadata: {
      crm_role: "agent",
      crm_agent_id: "synthetic-agent",
      crm_scopes: ["crm:read", "crm:edit"],
    },
  },
];

const DRIVE = GOOGLE_CAPABILITIES.files;
const NOW = new Date("2027-01-01T10:00:00.000Z");
const CONFIG: GoogleConsentDeps["config"] = {
  designatedAccounts: [DESIGNATED],
  allowedDomains: ["example.invalid"],
  allowedRedirectUris: ["http://127.0.0.1:5175/#/settings"],
  clientId: "synthetic-local-client",
  authorizationEndpoint: "http://127.0.0.1:54341/simulated-consent",
};
const GRANT = {
  accessToken: "SYNTH-TEST-ACCESS-STORED",
  refreshToken: "SYNTH-TEST-REFRESH-STORED",
  expiresAt: "2027-01-01T11:00:00.000Z",
};
const MINTED = {
  ok: true,
  accessToken: "SYNTH-TEST-ACCESS-MINTED",
  expiresAt: GRANT.expiresAt,
} as const;

const simulated = createTestGoogleProvider(() => NOW);
const mintScopedAccessToken = vi.fn(simulated.mintScopedAccessToken);

let database: PGlite;
let drive: typeof GoogleDrive;
let store: GoogleConsentStore;
let serve: (req: Request) => Promise<Response>;
let logs: string[];

const query = async (text: string, values: unknown[] = []) =>
  (await database.query<Record<string, unknown>>(text, values)).rows;

const salesIdOf = async (userId: string) =>
  Number(
    (await query("select id from public.sales where user_id = $1", [userId]))[0]
      .id,
  );

const connect = async (
  accountEmail: string,
  owner: string | null,
  scopes: readonly string[] = [...GOOGLE_READ_SCOPES, DRIVE],
) => {
  const accountId = await toAccountId(accountEmail);
  const credentialRef = crypto.randomUUID();
  const ownerSaleId = owner ? await salesIdOf(owner) : undefined;
  await store.transact(async (tx) => {
    await tx.put("credential", credentialRef, GRANT);
    await tx.put("connection", accountId, {
      accountId,
      accountEmail,
      connectedByUserId: owner ?? APPROVER,
      connectedAt: NOW.toISOString(),
      ownerSaleId,
      status: "connected",
      providerSubject: `simulated-subject:${accountEmail}`,
      credentialRef,
      scopes,
    });
  });
};

const readStored = async (accountEmail: string) => {
  const accountId = await toAccountId(accountEmail);
  return store.transact(async (tx) => ({
    connection: await tx.get("connection", accountId),
    credentials: (await tx.list("credential")).map(({ value }) => value),
  }));
};

const post = (user: string, body: string, handler = serve) =>
  handler(
    new Request("http://localhost/functions/v1/google-drive", {
      method: "POST",
      headers: { "x-test-user": user },
      body,
    }),
  );

const requestToken = (user: string, accountEmail: string) =>
  post(
    user,
    JSON.stringify({ action: "picker_token", account_email: accountEmail }),
  );

const expectRefusal = async (
  response: Response,
  status: number,
  code: string,
) => {
  const body = await response.json();
  expect(body).toEqual({ status, code, message: expect.any(String) });
  expect(response.status).toBe(status);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(JSON.stringify(body)).not.toContain("SYNTH-TEST");
};

beforeAll(async () => {
  database = await createTestDatabase();
  harness.database = database;
  await installTestVault(database);
  vi.stubGlobal("Deno", { env: { get: () => undefined }, serve: () => {} });
  store = (
    await import("../google-connect/index.ts")
  ).createVaultConsentStore();
  drive = await import("./index.ts");
  serve = drive.createGoogleDriveHandler({
    getConsentDeps: () => ({
      config: CONFIG,
      store,
      provider: { ...simulated, mintScopedAccessToken },
      now: () => NOW,
    }),
  });
  for (const { id, email, metadata = {}, secondary = [] } of MEMBERS) {
    await query(
      `insert into auth.users (id, email, is_sso_user, raw_user_meta_data, raw_app_meta_data)
       values ($1, $2, true, '{}', $3)`,
      [id, email, metadata],
    );
    await query(
      `update public.sales
       set email = $2, secondary_emails = $3, administrator = false, disabled = false
       where user_id = $1`,
      [id, email, secondary],
    );
  }
}, 120_000);

afterAll(async () => {
  vi.unstubAllGlobals();
  await database?.close();
});

beforeEach(async () => {
  mintScopedAccessToken
    .mockReset()
    .mockImplementation(simulated.mintScopedAccessToken);
  logs = [];
  for (const level of ["debug", "error", "info", "log", "warn"] as const) {
    vi.spyOn(console, level).mockImplementation((...args) => {
      logs.push(args.join(" "));
    });
  }
  await database.exec(
    "delete from vault.secrets; delete from public.crm_google_accounts;",
  );
});

afterEach(() => {
  expect(logs.join("\n")).not.toContain("SYNTH-TEST");
  vi.restoreAllMocks();
});

describe("picker_token", () => {
  it("returns a drive.file token to its owner without the refresh token", async () => {
    await connect(RILEY_EMAIL, RILEY);
    const before = await readStored(RILEY_EMAIL);

    const response = await requestToken(RILEY, RILEY_EMAIL);

    const text = await response.text();
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(JSON.parse(text)).toEqual({
      data: {
        accessToken: expect.stringMatching(/^SYNTH-TEST-ACCESS-/),
        expiresAt: GRANT.expiresAt,
      },
    });
    expect(text).not.toContain(GRANT.accessToken);
    expect(text).not.toContain(GRANT.refreshToken);
    expect(mintScopedAccessToken.mock.calls).toEqual([[GRANT, DRIVE]]);
    expect(await readStored(RILEY_EMAIL)).toEqual(before);
    expect(logs).toEqual(['google-drive {"outcome":"ok"}']);
  });

  it("refuses another person's account", async () => {
    await connect(SAM_EMAIL, SAM);
    await connect(SHARED, SAM);
    await connect(DESIGNATED, null);

    await expectRefusal(
      await requestToken(RILEY, SAM_EMAIL),
      403,
      "account_not_designated",
    );
    await expectRefusal(
      await requestToken(RILEY, SHARED),
      409,
      "account_owned_elsewhere",
    );
    await expectRefusal(
      await requestToken(APPROVER, DESIGNATED),
      409,
      "account_owned_elsewhere",
    );
    expect(mintScopedAccessToken).not.toHaveBeenCalled();
  });

  it("refuses an account without Drive access", async () => {
    await connect(RILEY_EMAIL, RILEY, GOOGLE_READ_SCOPES);

    await expectRefusal(
      await requestToken(RILEY, RILEY_EMAIL),
      403,
      "capability_missing",
    );
    expect(mintScopedAccessToken).not.toHaveBeenCalled();
  });

  it.each([
    ["a broader scope", [DRIVE, "https://www.googleapis.com/auth/drive"]],
    ["another scope", [GOOGLE_CAPABILITIES.read_mail]],
    ["no scope", []],
  ])("refuses when Google returns %s", async (_name, scopes) => {
    await connect(RILEY_EMAIL, RILEY);
    mintScopedAccessToken.mockResolvedValue({ ...MINTED, scopes });

    await expectRefusal(
      await requestToken(RILEY, RILEY_EMAIL),
      403,
      "scope_excessive",
    );
  });

  it("asks for a reconnect after Google revoked the access", async () => {
    await connect(RILEY_EMAIL, RILEY);
    mintScopedAccessToken.mockResolvedValue({ ok: false, reason: "revoked" });

    await expectRefusal(
      await requestToken(RILEY, RILEY_EMAIL),
      409,
      "reconnect_required",
    );
    expect(await readStored(RILEY_EMAIL)).toMatchObject({
      connection: {
        status: "reconnect_needed",
        reconnectReason: "provider_revoked",
      },
      credentials: [],
    });
  });

  it("keeps the connection and hides the cause when Google fails", async () => {
    await connect(RILEY_EMAIL, RILEY);
    const before = await readStored(RILEY_EMAIL);
    mintScopedAccessToken.mockRejectedValue(new Error(GRANT.refreshToken));

    await expectRefusal(
      await requestToken(RILEY, RILEY_EMAIL),
      502,
      "provider_error",
    );
    expect(await readStored(RILEY_EMAIL)).toEqual(before);
  });

  it("withholds the token when the account changed hands while Google answered", async () => {
    await connect(SHARED, RILEY);
    const riley = {
      kind: "human",
      userId: RILEY,
      client: "web",
      saleId: await salesIdOf(RILEY),
      administrator: false,
      role: "teammate",
      permissions: { read: true, edit: true, approve: false },
    } as const;
    mintScopedAccessToken.mockImplementation(async () => {
      await disconnectConnection(riley, SHARED, {
        store,
        provider: simulated,
        now: () => NOW,
      });
      await connect(SHARED, SAM);
      return { ...MINTED, scopes: [DRIVE] };
    });

    await expectRefusal(
      await requestToken(RILEY, SHARED),
      409,
      "account_owned_elsewhere",
    );
  });
});

describe("google-drive requests", () => {
  it("refuses an agent session", async () => {
    await expectRefusal(
      await requestToken(AGENT, RILEY_EMAIL),
      403,
      "human_required",
    );
  });

  it.each([
    ["no JSON", "{"],
    ["an unknown action", JSON.stringify({ action: "list_files" })],
    ["no account", JSON.stringify({ action: "picker_token" })],
    [
      "an extra field",
      JSON.stringify({
        action: "picker_token",
        account_email: RILEY_EMAIL,
        scope: "drive",
      }),
    ],
    [
      "an oversized body",
      JSON.stringify({
        action: "picker_token",
        account_email: `${"r".repeat(5000)}@example.invalid`,
      }),
    ],
  ])("refuses %s", async (_name, body) => {
    await expectRefusal(await post(RILEY, body), 400, "invalid_input");
  });

  it("answers 503 until the deployment provides Google access", async () => {
    const unconfigured = drive.createGoogleDriveHandler({
      getConsentDeps: drive.unavailableConsent,
    });
    const body = JSON.stringify({
      action: "picker_token",
      account_email: RILEY_EMAIL,
    });

    await expectRefusal(
      await post(RILEY, body, unconfigured),
      503,
      "config_invalid",
    );
  });
});
