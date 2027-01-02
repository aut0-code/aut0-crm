// @vitest-environment node
import type { PGlite } from "@electric-sql/pglite";
import { createFakeDrive } from "../_shared/fakeDrive.ts";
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
      trx
        .query(
          strings.reduce((text, part, index) => `${text}$${index}${part}`),
          values,
          { parsers: { [BIGINT_OID]: BigInt } },
        )
        .catch(({ message, code, hint }) => {
          // It also keeps the code and the hint of a Postgres error in `fields`.
          throw Object.assign(new Error(message), {
            fields: { message, code, hint },
          });
        }),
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
const refreshGrant = vi.fn(simulated.refreshGrant);

let database: PGlite;
let drive: typeof GoogleDrive;
let store: GoogleConsentStore;
let serve: (req: Request) => Promise<Response>;
let logs: string[];
let fakeDrive: ReturnType<typeof createFakeDrive>;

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
  grant = GRANT,
) => {
  const accountId = await toAccountId(accountEmail);
  const credentialRef = crypto.randomUUID();
  const ownerSaleId = owner ? await salesIdOf(owner) : undefined;
  await store.transact(async (tx) => {
    await tx.put("credential", credentialRef, grant);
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
  expect(JSON.stringify(body)).not.toContain("SYNTH-");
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
      provider: { ...simulated, mintScopedAccessToken, refreshGrant },
      now: () => NOW,
    }),
    fetch: (...args) => fakeDrive.fetch(...args),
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
  refreshGrant.mockReset().mockImplementation(simulated.refreshGrant);
  fakeDrive = createFakeDrive(GRANT.accessToken);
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
  expect(logs.join("\n")).not.toContain("SYNTH-");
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

describe("attach", () => {
  const COMPANY = 401;
  const OTHER_COMPANY = 402;
  const RUN_COMPANY = 403;
  const CONTACT = 411;
  const OTHER_CONTACT = 412;
  const DEAL = 421;
  const OTHER_DEAL = 422;
  const RUN = "run-attach";
  const REFRESHED_TOKEN = "SYNTH-TEST-ACCESS-REFRESHED";
  const FILE = {
    id: "synthetic-file-1",
    name: "Summit Ortho agreement",
    mimeType: "application/vnd.google-apps.document",
    webViewLink: "https://docs.google.com/document/d/synthetic-file-1/edit",
    trashed: false,
  };

  const requestAttach = (input: object = {}, user = RILEY) =>
    post(
      user,
      JSON.stringify({
        action: "attach",
        account_email: RILEY_EMAIL,
        file_id: FILE.id,
        company_id: COMPANY,
        ...input,
      }),
    );

  const storedFiles = () =>
    query("select * from public.crm_files order by google_file_id");

  const expectNothingStored = async () =>
    expect(await storedFiles()).toEqual([]);

  beforeAll(async () => {
    await database.exec(`
      insert into public.fixture_runs (run_id) values ('${RUN}');
      insert into public.companies (id, name, fixture_run_id) values
        (${COMPANY}, 'Summit Ortho', null), (${OTHER_COMPANY}, 'Lakeside Spine', null),
        (${RUN_COMPANY}, 'Run Practice', '${RUN}');
      insert into public.contacts (id, last_name, company_id) values
        (${CONTACT}, 'Provider', ${COMPANY}), (${OTHER_CONTACT}, 'Other', ${OTHER_COMPANY});
      insert into public.deals (id, name, company_id, stage) values
        (${DEAL}, 'Pilot', ${COMPANY}, 'initial'), (${OTHER_DEAL}, 'Other pilot', ${OTHER_COMPANY}, 'initial');
    `);
  });

  beforeEach(() => connect(RILEY_EMAIL, RILEY));

  afterEach(() => database.exec("delete from public.crm_files"));

  afterAll(() =>
    database.exec(`
      delete from public.deals where id in (${DEAL}, ${OTHER_DEAL});
      delete from public.contacts where id in (${CONTACT}, ${OTHER_CONTACT});
      delete from public.companies where id in (${COMPANY}, ${OTHER_COMPANY}, ${RUN_COMPANY});
      delete from public.fixture_runs where run_id = '${RUN}';
    `),
  );

  it("reads only the picked file", async () => {
    fakeDrive.addFile(FILE);
    fakeDrive.addFile({ ...FILE, id: "synthetic-file-2", name: "Not picked" });

    const response = await requestAttach({
      deal_id: DEAL,
      contact_id: CONTACT,
    });

    const text = await response.text();
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(
      fakeDrive.requests.map(({ method, url, token }) => ({
        method,
        address: `${url.origin}${url.pathname}`,
        params: Object.fromEntries(url.searchParams),
        token,
      })),
    ).toEqual([
      {
        method: "GET",
        address: `https://www.googleapis.com/drive/v3/files/${FILE.id}`,
        params: {
          fields: "id,name,mimeType,webViewLink,trashed",
          supportsAllDrives: "true",
        },
        token: GRANT.accessToken,
      },
    ]);
    const expected = {
      google_file_id: FILE.id,
      name: FILE.name,
      mime_type: FILE.mimeType,
      web_view_link: FILE.webViewLink,
      owner_account_id: await toAccountId(RILEY_EMAIL),
      company_id: COMPANY,
      deal_id: DEAL,
      contact_id: CONTACT,
      agreement_state: "none",
      attached_by_sales_id: await salesIdOf(RILEY),
    };
    const stored = await storedFiles();
    expect(stored).toEqual([expect.objectContaining(expected)]);
    const { data } = JSON.parse(text);
    expect(data).toMatchObject({ ...expected, id: stored[0].id });
    expect(data).not.toHaveProperty("fixture_run_id");
    expect(text).not.toContain("SYNTH-");
    expect(logs).toEqual(['google-drive {"outcome":"ok"}']);
  });

  it("refuses a typed file ID the person cannot open", async () => {
    fakeDrive.addFile(FILE);

    await expectRefusal(
      await requestAttach({ file_id: "typed-by-hand-1" }),
      404,
      "file_unavailable",
    );

    expect(fakeDrive.requests).toHaveLength(1);
    await expectNothingStored();
    expect(logs).toEqual([
      'google-drive {"outcome":"refused","code":"file_unavailable"}',
    ]);
  });

  it("refuses a file Google forbids", async () => {
    fakeDrive.addFile(FILE);
    fakeDrive.failNext(403);

    await expectRefusal(await requestAttach(), 404, "file_unavailable");
    await expectNothingStored();
  });

  it.each([
    ["a file in the trash", { trashed: true }, 404, "file_unavailable"],
    ["another file", { id: "synthetic-file-2" }, 404, "file_unavailable"],
    [
      "a link to a lookalike host",
      { webViewLink: "https://drive.google.com.evil.example/file/d/1" },
      422,
      "link_refused",
    ],
    [
      "a link that hides its host",
      { webViewLink: "https://docs.google.com@evil.example/file/d/1" },
      422,
      "link_refused",
    ],
    [
      "a link without https",
      { webViewLink: "http://docs.google.com/document/d/1" },
      422,
      "link_refused",
    ],
    ["no link", { webViewLink: undefined }, 422, "link_refused"],
  ])(
    "stores nothing when Google returns %s",
    async (_name, change, status, code) => {
      fakeDrive.addFile({ ...FILE, ...change }, FILE.id);

      await expectRefusal(await requestAttach(), status, code);
      await expectNothingStored();
    },
  );

  it("refreshes once after Google refuses the token", async () => {
    refreshGrant.mockResolvedValue({
      ok: true,
      grant: { ...GRANT, accessToken: REFRESHED_TOKEN },
    });
    fakeDrive.addFile(FILE);
    fakeDrive.acceptToken(REFRESHED_TOKEN);

    const response = await requestAttach();

    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain("SYNTH-");
    expect(
      fakeDrive.requests.map(({ url, token }) => [url.pathname, token]),
    ).toEqual([
      [`/drive/v3/files/${FILE.id}`, GRANT.accessToken],
      [`/drive/v3/files/${FILE.id}`, REFRESHED_TOKEN],
    ]);
    expect(await storedFiles()).toHaveLength(1);
  });

  it("gives up when Google refuses the refreshed token too", async () => {
    fakeDrive.addFile(FILE);
    fakeDrive.acceptToken("no-token-is-accepted");

    await expectRefusal(await requestAttach(), 502, "provider_error");
    expect(fakeDrive.requests).toHaveLength(2);
    await expectNothingStored();
  });

  it.each([429, 500])("hides Google's %i answer", async (status) => {
    fakeDrive.addFile(FILE);
    fakeDrive.failNext(status);

    await expectRefusal(await requestAttach(), 502, "provider_error");
    expect(fakeDrive.requests).toHaveLength(1);
    await expectNothingStored();
  });

  it("hides the cause when the request to Google fails", async () => {
    vi.spyOn(fakeDrive, "fetch").mockRejectedValue(
      new Error(GRANT.accessToken),
    );

    await expectRefusal(await requestAttach(), 502, "provider_error");
    await expectNothingStored();
  });

  it("checks the account before asking Google", async () => {
    const expired = { ...GRANT, expiresAt: NOW.toISOString() };
    await connect(SAM_EMAIL, SAM);
    await connect(SHARED, SAM, undefined, expired);
    await connect(DESIGNATED, null, undefined, expired);

    await expectRefusal(
      await requestAttach({ account_email: SAM_EMAIL }),
      403,
      "account_not_designated",
    );
    await expectRefusal(
      await requestAttach({ account_email: SHARED }),
      409,
      "account_owned_elsewhere",
    );
    await expectRefusal(
      await requestAttach({ account_email: DESIGNATED }, APPROVER),
      409,
      "account_owned_elsewhere",
    );
    expect(refreshGrant).not.toHaveBeenCalled();
    expect(fakeDrive.requests).toEqual([]);
    await expectNothingStored();
  });

  it("asks Google nothing when the account changes hands after the first check", async () => {
    await connect(SHARED, RILEY);
    const transact = store.transact;
    vi.spyOn(store, "transact").mockImplementationOnce(async (work) => {
      const result = await transact(work);
      await query("delete from public.crm_google_accounts");
      await connect(SHARED, SAM);
      return result;
    });

    await expectRefusal(
      await requestAttach({ account_email: SHARED }),
      409,
      "account_owned_elsewhere",
    );
    expect(fakeDrive.requests).toEqual([]);
  });

  it("refuses an account without Drive access before asking Google", async () => {
    await connect(RILEY_EMAIL, RILEY, GOOGLE_READ_SCOPES);

    await expectRefusal(await requestAttach(), 403, "capability_missing");
    expect(fakeDrive.requests).toEqual([]);
  });

  it("stores nothing when the account is disconnected while Google answers", async () => {
    fakeDrive.addFile(FILE);
    const answer = fakeDrive.fetch;
    vi.spyOn(fakeDrive, "fetch").mockImplementation(async (...args) => {
      await query(
        `update public.crm_google_accounts
         set status = 'disconnected', capabilities = '{}', disconnected_at = now()`,
      );
      return answer(...args);
    });

    await expectRefusal(await requestAttach(), 403, "capability_missing");
    await expectNothingStored();
  });

  it.each([
    ["an empty file ID", { file_id: "" }],
    ["a short file ID", { file_id: "short" }],
    ["a path as file ID", { file_id: "../files/synthetic-file-1" }],
    ["a query in the file ID", { file_id: "synthetic-file-1?q=1" }],
    ["a line break in the file ID", { file_id: "synthetic-file-1\n" }],
    ["a company that is not a number", { company_id: "401" }],
    ["a fractional company", { company_id: 401.5 }],
    ["a name from the browser", { name: "Chosen by the browser" }],
  ])("refuses %s before asking Google", async (_name, input) => {
    fakeDrive.addFile(FILE);

    await expectRefusal(await requestAttach(input), 400, "invalid_input");
    expect(fakeDrive.requests).toEqual([]);
    await expectNothingStored();
  });

  it.each([
    [
      "Patient name: Synthetic Person",
      "application/vnd.google-apps.document",
      "Document",
    ],
    [
      "Offer brief.docx",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "Offer brief",
    ],
    [
      "Comments: quarterly planning",
      "application/vnd.google-apps.document",
      "Document",
    ],
    ["Comments: quarterly planning.pdf", "application/pdf", "PDF"],
    ["Sub\u200bject: quarterly planning", "application/x-synthetic", "File"],
    ["\u200b", "application/vnd.google-apps.spreadsheet", "Spreadsheet"],
    ["\u200b.pdf", "application/pdf", "PDF"],
    ["Offer brief.docx", "application/vnd.google-apps.document", "Document"],
    ["Team comments.PDF", "application/pdf", "Team comments"],
  ])("stores %j (%s) as %s", async (name, mimeType, storedName) => {
    fakeDrive.addFile({ ...FILE, name, mimeType });

    const text = await (await requestAttach()).text();

    expect(JSON.parse(text).data.name).toBe(storedName);
    expect(text).not.toContain(name);
    expect(logs.join("\n")).not.toContain(name);
    expect(await storedFiles()).toMatchObject([{ name: storedName }]);
  });

  it.each([
    ["an unknown company", { company_id: 499 }, 404, "company_not_found"],
    [
      "a company of a test run",
      { company_id: RUN_COMPANY },
      404,
      "company_not_found",
    ],
    [
      "a deal of another company",
      { deal_id: OTHER_DEAL },
      400,
      "invalid_input",
    ],
    [
      "a contact of another company",
      { contact_id: OTHER_CONTACT },
      400,
      "invalid_input",
    ],
  ])("refuses %s", async (_name, input, status, code) => {
    fakeDrive.addFile(FILE);

    await expectRefusal(await requestAttach(input), status, code);
    await expectNothingStored();
  });
});

describe("create_folder", () => {
  const COMPANY = 501;
  const RUN_COMPANY = 502;
  const RUN = "run-create-folder";
  const COMPANY_NAME = "Summit Ortho Inc.";
  const FOLDER_ID = "synthetic-folder-1";
  const FOLDER_LINK = `https://drive.google.com/drive/folders/${FOLDER_ID}`;
  const FOLDER_TYPE = "application/vnd.google-apps.folder";
  const REFRESHED_TOKEN = "SYNTH-TEST-ACCESS-REFRESHED";
  const FILE_PARAMS = {
    fields: "id,name,mimeType,webViewLink,trashed",
    supportsAllDrives: "true",
  };
  const GENERATE = "GET /drive/v3/files/generateIds";
  const CREATE = "POST /drive/v3/files";
  const READ = `GET /drive/v3/files/${FOLDER_ID}`;
  const AS_SAM = { account_email: SAM_EMAIL };

  const requestFolder = (input: object = {}, user = RILEY) =>
    post(
      user,
      JSON.stringify({
        action: "create_folder",
        account_email: RILEY_EMAIL,
        company_id: COMPANY,
        ...input,
      }),
    );

  const storedFolders = () =>
    query("select * from public.crm_company_drive_folders order by id");

  const expectOneFolder = async (status: "pending" | "created") => {
    expect(fakeDrive.folders()).toHaveLength(1);
    expect(await storedFolders()).toMatchObject([
      { status, google_file_id: fakeDrive.folders()[0].id },
    ]);
  };

  const driveCalls = () =>
    fakeDrive.requests.map(({ method, url }) => `${method} ${url.pathname}`);

  const reserveFor = async (owner: string, accountEmail: string) =>
    query(
      `insert into public.crm_company_drive_folders
         (company_id, google_file_id, owner_account_id, created_by_sales_id)
       values ($1, $2, $3, $4)`,
      [
        COMPANY,
        FOLDER_ID,
        await toAccountId(accountEmail),
        await salesIdOf(owner),
      ],
    );

  const onDriveCall = (
    pathname: string,
    work: (answer: Response) => Promise<Response | void>,
  ) => {
    const answer = fakeDrive.fetch;
    vi.spyOn(fakeDrive, "fetch").mockImplementation(async (input, init) => {
      const response = await answer(input, init);
      return new URL(String(input)).pathname === pathname
        ? ((await work(response)) ?? response)
        : response;
    });
  };

  const useRefreshedToken = () => {
    refreshGrant.mockResolvedValue({
      ok: true,
      grant: { ...GRANT, accessToken: REFRESHED_TOKEN },
    });
    fakeDrive.acceptToken(REFRESHED_TOKEN);
  };

  beforeAll(() =>
    database.exec(`
      insert into public.fixture_runs (run_id) values ('${RUN}');
      insert into public.companies (id, name, fixture_run_id) values
        (${COMPANY}, '${COMPANY_NAME}', null), (${RUN_COMPANY}, 'Run Practice', '${RUN}');
    `),
  );

  beforeEach(() => connect(RILEY_EMAIL, RILEY));

  afterEach(async () => {
    await database.exec("delete from public.crm_company_drive_folders");
    await query("update public.companies set name = $1 where id = $2", [
      COMPANY_NAME,
      COMPANY,
    ]);
  });

  afterAll(() =>
    database.exec(`
      delete from public.companies where id in (${COMPANY}, ${RUN_COMPANY});
      delete from public.fixture_runs where run_id = '${RUN}';
    `),
  );

  it("creating the folder twice leaves one folder", async () => {
    const first = await requestFolder();

    const text = await first.text();
    expect(first.status).toBe(200);
    expect(first.headers.get("Cache-Control")).toBe("no-store");
    expect(text).not.toContain("SYNTH-");
    const { data } = JSON.parse(text);
    expect(data).toMatchObject({
      company_id: COMPANY,
      google_file_id: FOLDER_ID,
      owner_account_id: await toAccountId(RILEY_EMAIL),
      created_by_sales_id: await salesIdOf(RILEY),
      status: "created",
      web_view_link: FOLDER_LINK,
    });
    expect(data).not.toHaveProperty("fixture_run_id");
    const calls = fakeDrive.requests.map(({ method, url, token, body }) => ({
      method,
      address: `${url.origin}${url.pathname}`,
      params: Object.fromEntries(url.searchParams),
      token,
      body,
    }));
    expect(calls).toEqual([
      {
        method: "GET",
        address: "https://www.googleapis.com/drive/v3/files/generateIds",
        params: { count: "1", space: "drive" },
        token: GRANT.accessToken,
        body: undefined,
      },
      {
        method: "POST",
        address: "https://www.googleapis.com/drive/v3/files",
        params: FILE_PARAMS,
        token: GRANT.accessToken,
        body: { id: FOLDER_ID, name: COMPANY_NAME, mimeType: FOLDER_TYPE },
      },
    ]);

    const second = await requestFolder();

    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ data });
    expect(fakeDrive.requests).toHaveLength(calls.length);
    await expectOneFolder("created");
    expect(logs).toEqual(Array(2).fill('google-drive {"outcome":"ok"}'));
  });

  it("a retry after a lost answer leaves one folder", async () => {
    fakeDrive.loseNextCreateAnswer();

    await expectRefusal(await requestFolder(), 502, "provider_error");
    await expectOneFolder("pending");

    const retry = await requestFolder();

    expect(retry.status).toBe(200);
    expect((await retry.json()).data).toMatchObject({
      google_file_id: FOLDER_ID,
      status: "created",
      web_view_link: FOLDER_LINK,
    });
    expect(driveCalls()).toEqual([GENERATE, CREATE, CREATE, READ]);
    await expectOneFolder("created");
  });

  it("two concurrent creates leave one folder", async () => {
    let waiting = 0;
    let release = () => {};
    const bothHaveAnId = new Promise<void>((resolve) => {
      release = resolve;
    });
    onDriveCall("/drive/v3/files/generateIds", async () => {
      waiting += 1;
      if (waiting === 2) release();
      await bothHaveAnId;
    });

    const responses = await Promise.all([requestFolder(), requestFolder()]);

    expect(responses.map(({ status }) => status)).toEqual([200, 200]);
    const [first, second] = await Promise.all(
      responses.map((response) => response.json()),
    );
    expect(second).toEqual(first);
    expect(driveCalls().filter((call) => call === GENERATE)).toHaveLength(2);
    const createdIds = fakeDrive.requests
      .filter(({ method }) => method === "POST")
      .map(({ body }) => (body as { id: string }).id);
    expect(createdIds).toEqual(Array(2).fill(first.data.google_file_id));
    await expectOneFolder("created");
  });

  it("refuses another account until the folder is created, then returns it", async () => {
    await connect(SAM_EMAIL, SAM);
    await reserveFor(RILEY, RILEY_EMAIL);

    await expectRefusal(
      await requestFolder(AS_SAM, SAM),
      409,
      "folder_pending",
    );
    expect(fakeDrive.requests).toEqual([]);

    const created = await (await requestFolder()).json();
    const calls = driveCalls();
    const response = await requestFolder(AS_SAM, SAM);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(created);
    expect(calls).toEqual([CREATE]);
    expect(driveCalls()).toEqual(calls);
    await expectOneFolder("created");
  });

  it("creates nothing when another account reserves the folder first", async () => {
    await connect(SAM_EMAIL, SAM);
    onDriveCall("/drive/v3/files/generateIds", async () => {
      await reserveFor(SAM, SAM_EMAIL);
    });

    await expectRefusal(await requestFolder(), 409, "folder_pending");
    expect(driveCalls()).toEqual([GENERATE]);
    expect(await storedFolders()).toMatchObject([
      { owner_account_id: await toAccountId(SAM_EMAIL), status: "pending" },
    ]);
  });

  it.each([
    ["sensitive text", "Patient name: Synthetic Person"],
    ["only invisible characters", "\u200b"],
    ["a line break", "Summit\nOrtho"],
    ["a control character", "Summit\u0085Ortho"],
    ["more than 200 characters", "n".repeat(201)],
  ])("names the folder Folder for a name with %s", async (_name, name) => {
    await query("update public.companies set name = $1 where id = $2", [
      name,
      COMPANY,
    ]);

    const response = await requestFolder();

    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain(name);
    expect(fakeDrive.folders()).toMatchObject([{ name: "Folder" }]);
    expect(JSON.stringify(fakeDrive.requests)).not.toContain(name);
    expect(logs.join("\n")).not.toContain(name);
  });

  it("uses one refreshed token for the rest of the request", async () => {
    useRefreshedToken();

    const response = await requestFolder();

    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain("SYNTH-");
    expect(driveCalls()).toEqual([GENERATE, GENERATE, CREATE]);
    expect(fakeDrive.requests.map(({ token }) => token)).toEqual([
      GRANT.accessToken,
      REFRESHED_TOKEN,
      REFRESHED_TOKEN,
    ]);
    expect(refreshGrant).toHaveBeenCalledTimes(1);
    await expectOneFolder("created");
  });

  it("refreshes once when Google refuses the token for the new folder", async () => {
    await reserveFor(RILEY, RILEY_EMAIL);
    useRefreshedToken();

    expect((await requestFolder()).status).toBe(200);
    expect(driveCalls()).toEqual([CREATE, CREATE]);
    await expectOneFolder("created");
  });

  it("refreshes only once in a request", async () => {
    useRefreshedToken();
    onDriveCall("/drive/v3/files/generateIds", async ({ ok }) => {
      if (ok) fakeDrive.acceptToken("no-token-is-accepted");
    });

    await expectRefusal(await requestFolder(), 502, "provider_error");
    expect(driveCalls()).toEqual([GENERATE, GENERATE, CREATE]);
    expect(refreshGrant).toHaveBeenCalledTimes(1);
    expect(await storedFolders()).toMatchObject([{ status: "pending" }]);
  });

  it.each([
    ["in the trash", { trashed: true }, 502, "provider_error"],
    ["with another ID", { id: "synthetic-folder-9" }, 502, "provider_error"],
    [
      "that is not a folder",
      { mimeType: "application/pdf" },
      502,
      "provider_error",
    ],
    [
      "with a link to another host",
      { webViewLink: "https://drive.google.com.evil.example/folders/1" },
      422,
      "link_refused",
    ],
    ["without a link", { webViewLink: undefined }, 422, "link_refused"],
  ])(
    "keeps the folder pending when Google holds one %s",
    async (_name, change, status, code) => {
      await reserveFor(RILEY, RILEY_EMAIL);
      fakeDrive.addFile(
        {
          id: FOLDER_ID,
          name: COMPANY_NAME,
          mimeType: FOLDER_TYPE,
          webViewLink: FOLDER_LINK,
          trashed: false,
          ...change,
        },
        FOLDER_ID,
      );

      await expectRefusal(await requestFolder(), status, code);
      expect(driveCalls()).toEqual([CREATE, READ]);
      expect(await storedFolders()).toMatchObject([{ status: "pending" }]);
    },
  );

  it("keeps the folder pending when the new folder has a refused link", async () => {
    onDriveCall("/drive/v3/files", async (answer) =>
      Response.json({
        ...(await answer.json()),
        webViewLink: "https://evil.example/folders/1",
      }),
    );

    await expectRefusal(await requestFolder(), 422, "link_refused");
    await expectOneFolder("pending");
  });

  it("reserves nothing when Google gives no ID", async () => {
    fakeDrive.failNext(500);

    await expectRefusal(await requestFolder(), 502, "provider_error");
    expect(driveCalls()).toEqual([GENERATE]);
    expect(await storedFolders()).toEqual([]);
  });

  it.each([
    ["a malformed ID", { ids: ["../SYNTH-SECRET"] }],
    ["an empty list", { ids: [] }],
  ])("reserves nothing when Google answers %s", async (_name, body) => {
    onDriveCall("/drive/v3/files/generateIds", async () => Response.json(body));

    await expectRefusal(await requestFolder(), 502, "provider_error");
    expect(driveCalls()).toEqual([GENERATE]);
    expect(await storedFolders()).toEqual([]);
  });

  it.each([403, 429, 500])(
    "hides Google's %i answer and finishes on a retry",
    async (status) => {
      await reserveFor(RILEY, RILEY_EMAIL);
      fakeDrive.failNext(status);

      await expectRefusal(await requestFolder(), 502, "provider_error");
      expect(await storedFolders()).toMatchObject([{ status: "pending" }]);

      expect((await requestFolder()).status).toBe(200);
      await expectOneFolder("created");
    },
  );

  it("keeps the folder pending when the account is disconnected while Google answers", async () => {
    onDriveCall("/drive/v3/files", async () => {
      await query(
        `update public.crm_google_accounts
         set status = 'disconnected', capabilities = '{}', disconnected_at = now()`,
      );
    });

    await expectRefusal(await requestFolder(), 403, "capability_missing");
    await expectOneFolder("pending");
  });

  it.each([
    ["an agent", {}, AGENT, 403, "human_required"],
    ["another person's account", AS_SAM, RILEY, 403, "account_not_designated"],
    [
      "a shared account of a teammate",
      { account_email: SHARED },
      RILEY,
      409,
      "account_owned_elsewhere",
    ],
    [
      "an unknown company",
      { company_id: 599 },
      RILEY,
      404,
      "company_not_found",
    ],
    [
      "a company of a test run",
      { company_id: RUN_COMPANY },
      RILEY,
      404,
      "company_not_found",
    ],
    [
      "a company that is not a number",
      { company_id: "501" },
      RILEY,
      400,
      "invalid_input",
    ],
    [
      "a name from the browser",
      { name: "Chosen by the browser" },
      RILEY,
      400,
      "invalid_input",
    ],
  ])(
    "refuses %s before asking Google",
    async (_name, input, user, status, code) => {
      await connect(SAM_EMAIL, SAM);
      await connect(SHARED, SAM);

      await expectRefusal(await requestFolder(input, user), status, code);
      expect(fakeDrive.requests).toEqual([]);
      expect(await storedFolders()).toEqual([]);
    },
  );

  it("refuses an account without Drive access before asking Google", async () => {
    await connect(RILEY_EMAIL, RILEY, GOOGLE_READ_SCOPES);

    await expectRefusal(await requestFolder(), 403, "capability_missing");
    expect(fakeDrive.requests).toEqual([]);
  });

  it("the fake Drive refuses to list files", async () => {
    await expect(
      fakeDrive.fetch("https://www.googleapis.com/drive/v3/files", {
        headers: { Authorization: `Bearer ${GRANT.accessToken}` },
      }),
    ).rejects.toThrow("The fake Drive only reads one file by its ID");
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
      fetch: fakeDrive.fetch,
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

describe("crm_files", () => {
  const RUNNER = "00000000-0000-4000-8000-000000009035";
  const DISABLED = "00000000-0000-4000-8000-000000009036";
  const NON_MEMBER = "00000000-0000-4000-8000-000000009037";
  const RUN = "run-a";
  const COMPANY = 101;
  const OTHER_COMPANY = 102;
  const RUN_COMPANY = 103;
  const CONTACT = 201;
  const KEPT_CONTACT = 202;
  const LINKED_CONTACT = 203;
  const OTHER_CONTACT = 204;
  const RUN_CONTACT = 205;
  const DEAL = 301;
  const OTHER_DEAL = 302;
  const FILE_ID = "synthetic-file-1";
  const LINK = `https://docs.google.com/document/d/${FILE_ID}/edit?usp=drivesdk`;
  const DOCUMENT = "application/vnd.google-apps.document";
  const WORD =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

  interface Attachment {
    actor?: string;
    account?: string;
    company?: number;
    deal?: number | null;
    contact?: number | null;
    fileId?: string | null;
    name?: string | null;
    mimeType?: string | null;
    link?: string | null;
  }

  const attach = async ({
    actor = RILEY,
    account = RILEY_EMAIL,
    company = COMPANY,
    deal = null,
    contact = null,
    fileId = FILE_ID,
    name = "Summit Ortho agreement",
    mimeType = DOCUMENT,
    link = LINK,
  }: Attachment = {}) => {
    const [file] = await query(
      "select * from crm_private.attach_crm_file($1, $2, $3, $4, $5, $6, $7, $8, $9)",
      [
        await salesIdOf(actor),
        await toAccountId(account),
        company,
        deal,
        contact,
        fileId,
        name,
        mimeType,
        link,
      ],
    );
    return file;
  };

  const attempt = async (work: () => Promise<unknown>) => {
    await database.exec("savepoint attempt");
    const error = await work().then(
      () => ({ code: "no error" }),
      ({ code, message, detail, hint, where }) => ({
        code,
        message,
        detail,
        hint,
        where,
      }),
    );
    await database.exec("rollback to savepoint attempt");
    return error;
  };

  const attemptSql = (sql: string) => attempt(() => database.exec(sql));

  const become = async (
    role: string,
    userId?: string,
    appMetadata?: Record<string, string>,
  ) => {
    await database.exec("reset role");
    await query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify({ role, sub: userId, app_metadata: appMetadata }),
    ]);
    await database.exec(`set local role ${role}`);
  };

  const filesSeenBy = async (userId: string) => {
    await become("authenticated", userId);
    const files = await query("select id from public.crm_files order by id");
    await database.exec("reset role");
    return files.map(({ id }) => id);
  };

  const contactOfFile = async () =>
    (await query("select contact_id from public.crm_files"))[0].contact_id;

  beforeEach(async () => {
    await database.exec("begin");
    await database.exec(`
      insert into public.fixture_runs (run_id) values ('${RUN}');
      insert into auth.users (id, email, is_sso_user) values
        ('${RUNNER}', 'runner@example.invalid', true),
        ('${DISABLED}', 'disabled@example.invalid', true),
        ('${NON_MEMBER}', 'outsider@example.invalid', true);
      delete from public.sales where user_id = '${NON_MEMBER}';
      update public.sales set fixture_run_id = '${RUN}' where user_id = '${RUNNER}';
      insert into public.companies (id, name, fixture_run_id) values
        (${COMPANY}, 'Summit Ortho', null), (${OTHER_COMPANY}, 'Lakeside Spine', null),
        (${RUN_COMPANY}, 'Run Practice', '${RUN}');
      insert into public.contacts (id, last_name, company_id, fixture_run_id) values
        (${CONTACT}, 'Provider', ${COMPANY}, null), (${KEPT_CONTACT}, 'Kept', ${OTHER_COMPANY}, null),
        (${LINKED_CONTACT}, 'Linked', ${OTHER_COMPANY}, null), (${OTHER_CONTACT}, 'Other', ${OTHER_COMPANY}, null),
        (${RUN_CONTACT}, 'Runner', ${RUN_COMPANY}, '${RUN}');
      insert into public.contact_company_memberships (contact_id, company_id, role)
      values (${LINKED_CONTACT}, ${COMPANY}, 'doctor');
      insert into public.deals (id, name, company_id, stage) values
        (${DEAL}, 'Pilot', ${COMPANY}, 'initial'), (${OTHER_DEAL}, 'Other pilot', ${OTHER_COMPANY}, 'initial');
    `);
    for (const [email, owner, run] of [
      [RILEY_EMAIL, RILEY, null],
      [SAM_EMAIL, SAM, null],
      ["agent@example.invalid", AGENT, null],
      ["disabled@example.invalid", DISABLED, null],
      ["runner@example.invalid", RUNNER, RUN],
    ] as const)
      await query(
        `insert into public.crm_google_accounts
           (account_id, account_email, owner_sales_id, capabilities, status, connected_at, fixture_run_id)
         values ($1, $2, $3, $4, 'connected', now(), $5)`,
        [await toAccountId(email), email, await salesIdOf(owner), [DRIVE], run],
      );
  });

  afterEach(() => database.exec("rollback"));

  describe("attach_crm_file", () => {
    it("stores the link for the person, account, company, deal and contact", async () => {
      expect(await attach({ deal: DEAL, contact: CONTACT })).toMatchObject({
        google_file_id: FILE_ID,
        name: "Summit Ortho agreement",
        mime_type: DOCUMENT,
        web_view_link: LINK,
        owner_account_id: await toAccountId(RILEY_EMAIL),
        company_id: COMPANY,
        deal_id: DEAL,
        contact_id: CONTACT,
        agreement_state: "none",
        agreement_set_by_sales_id: null,
        agreement_set_at: null,
        attached_by_sales_id: await salesIdOf(RILEY),
        attached_at: expect.any(Date),
        fixture_run_id: null,
      });
      expect(
        await attach({
          actor: RUNNER,
          account: "runner@example.invalid",
          company: RUN_COMPANY,
          contact: RUN_CONTACT,
          link: `https://drive.google.com/file/d/${FILE_ID}/view`,
        }),
      ).toMatchObject({ fixture_run_id: RUN });
    });

    it("accepts a contact who belongs to the company through a membership", async () => {
      expect(await attach({ contact: LINKED_CONTACT })).toMatchObject({
        contact_id: LINKED_CONTACT,
      });
    });

    it.each([
      ["Signed agreement.PDF", "application/pdf", "Signed agreement"],
      ["Offer brief.docx", WORD, "Offer brief"],
      ["Office photo.jpeg", "IMAGE/JPEG", "Office photo"],
      ["Patient name: Synthetic Person", DOCUMENT, "Document"],
      ["Patient name: Synthetic Person.pdf", "application/pdf", "PDF"],
      [
        "Claim 20270101",
        "application/vnd.google-apps.spreadsheet",
        "Spreadsheet",
      ],
      [
        "Claim 20270101",
        "application/vnd.google-apps.presentation",
        "Presentation",
      ],
      ["Claim 20270101", "application/vnd.google-apps.folder", "Folder"],
      ["Claim 20270101", "video/mp4", "File"],
      ["Agreement.pdf", WORD, "Document"],
      ["Agreement.docx.pdf", "application/pdf", "PDF"],
      ["Forwarded.eml", "message/rfc822", "File"],
      ["Line\nbreak", DOCUMENT, "Document"],
      ["n".repeat(201), DOCUMENT, "Document"],
      [".pdf", "application/pdf", "PDF"],
      [null, DOCUMENT, "Document"],
    ])(
      "stores the name %j of type %s as %s",
      async (name, mimeType, stored) => {
        expect(await attach({ name, mimeType })).toMatchObject({
          name: stored,
        });
      },
    );

    it("keeps the agreement state, deal and contact when a file is attached again", async () => {
      const first = await attach({ deal: DEAL, contact: CONTACT });
      const samId = await salesIdOf(SAM);
      await query(
        "update public.crm_files set agreement_state = 'waiting', agreement_set_by_sales_id = $1, agreement_set_at = now()",
        [samId],
      );

      const again = await attach({
        actor: SAM,
        account: SAM_EMAIL,
        name: "Renamed agreement",
      });

      expect(again).toMatchObject({
        id: first.id,
        name: "Renamed agreement",
        owner_account_id: await toAccountId(SAM_EMAIL),
        attached_by_sales_id: samId,
        deal_id: DEAL,
        contact_id: CONTACT,
        agreement_state: "waiting",
        agreement_set_by_sales_id: samId,
        agreement_set_at: expect.any(Date),
      });
      expect(await query("select id from public.crm_files")).toHaveLength(1);
      expect(await attach({ company: OTHER_COMPANY })).not.toMatchObject({
        id: first.id,
      });
    });

    it("refuses an agent, a disabled member and an unknown member", async () => {
      const forbidden = { code: "42501", hint: "crm_file_actor_forbidden" };
      await query(
        "update public.sales set disabled = true where user_id = $1",
        [DISABLED],
      );

      for (const [actor, account] of [
        [AGENT, "agent@example.invalid"],
        [DISABLED, "disabled@example.invalid"],
      ])
        expect(await attempt(() => attach({ actor, account }))).toMatchObject(
          forbidden,
        );
      await query(
        `update auth.users set raw_app_meta_data = '{"actor_type": "agent"}' where id = $1`,
        [RILEY],
      );
      expect(await attempt(() => attach())).toMatchObject(forbidden);
      expect(
        await attemptSql(
          `select crm_private.attach_crm_file(-1, '', ${COMPANY}, null, null, '', '', '', '')`,
        ),
      ).toMatchObject(forbidden);
    });

    it("refuses an account that is not the person's own connected Drive account", async () => {
      const forbidden = { code: "42501", hint: "crm_file_account_forbidden" };
      const refusedAfter = async (change: string) => {
        await database.exec("savepoint changed");
        await database.exec(change);
        expect(await attempt(() => attach())).toMatchObject(forbidden);
        await database.exec("rollback to savepoint changed");
      };

      expect(await attempt(() => attach({ account: SAM_EMAIL }))).toMatchObject(
        forbidden,
      );
      await refusedAfter(
        "update public.crm_google_accounts set status = 'reconnect_needed', capabilities = '{}'",
      );
      await refusedAfter(
        `update public.crm_google_accounts set capabilities = array['${GOOGLE_CAPABILITIES.read_mail}']`,
      );
      await refusedAfter(
        `update public.crm_google_accounts set fixture_run_id = '${RUN}'`,
      );
      expect(await attempt(() => attach())).toEqual({ code: "no error" });
    });

    it("refuses a company, deal or contact outside the person's scope or the company", async () => {
      const run = { actor: RUNNER, account: "runner@example.invalid" };
      const company = { code: "P0002", hint: "crm_file_company_not_found" };
      const deal = { code: "22023", hint: "crm_file_deal_invalid" };
      const contact = { code: "22023", hint: "crm_file_contact_invalid" };

      for (const [attachment, refusal] of [
        [{ company: RUN_COMPANY }, company],
        [{ company: 999 }, company],
        [{ ...run, company: COMPANY }, company],
        [{ deal: OTHER_DEAL }, deal],
        [{ deal: 999 }, deal],
        [{ contact: OTHER_CONTACT }, contact],
        [{ contact: RUN_CONTACT }, contact],
        [{ ...run, company: RUN_COMPANY, deal: DEAL }, deal],
        [{ ...run, company: RUN_COMPANY, contact: CONTACT }, contact],
      ] as const)
        expect(await attempt(() => attach(attachment))).toMatchObject(refusal);
    });

    it.each([
      ["another host", { link: "https://evil.example.invalid/SYNTH-SECRET" }],
      [
        "a lookalike host",
        { link: "https://docs.google.com.evil.invalid/SYNTH-SECRET" },
      ],
      [
        "a host behind user info",
        { link: "https://docs.google.com@evil.invalid/SYNTH-SECRET" },
      ],
      ["a port", { link: "https://docs.google.com:8443/SYNTH-SECRET" }],
      ["plain http", { link: "http://docs.google.com/SYNTH-SECRET" }],
      ["a script link", { link: "javascript:SYNTH-SECRET" }],
      ["a link with a space", { link: `${LINK} SYNTH-SECRET` }],
      ["a link with a line break", { link: `${LINK}\nSYNTH-SECRET` }],
      ["a link with a backslash", { link: `${LINK}\\SYNTH-SECRET` }],
      ["a link without a path", { link: "https://drive.google.com/" }],
      ["an oversized link", { link: LINK.padEnd(1201, "x") }],
      ["no link", { link: null }],
      ["a malformed file ID", { fileId: "SYNTH-SECRET/../x" }],
      ["no file ID", { fileId: null }],
      ["a malformed type", { mimeType: "SYNTH-SECRET" }],
      ["no type", { mimeType: null }],
    ] satisfies [string, Attachment][])(
      "refuses %s without repeating the row",
      async (_name, attachment) => {
        const error = await attempt(() =>
          attach({ name: "Row marker", ...attachment }),
        );

        expect(error).toMatchObject({
          code: "22023",
          message: "invalid crm file row",
          hint: "crm_file_invalid",
        });
        expect(JSON.stringify(error)).not.toMatch(
          /SYNTH-SECRET|Row marker|docs\.google|drive\.google/i,
        );
      },
    );
  });

  it("refuses a sensitive name or a partial agreement on the table itself", async () => {
    await attach();

    for (const change of [
      "name = 'Patient name: Synthetic Person'",
      "name = 'Agreement.pdf'",
      "name = E'Line\\nbreak'",
      "web_view_link = 'https://example.invalid/file'",
      "agreement_state = 'lost', agreement_set_at = now()",
      "agreement_state = 'signed'",
      "agreement_set_at = now()",
    ])
      expect(
        await attemptSql(`update public.crm_files set ${change}`),
      ).toMatchObject({ code: "23514" });
  });

  it("shows a member only the files of their own fixture scope", async () => {
    const file = await attach();
    const runFile = await attach({
      actor: RUNNER,
      account: "runner@example.invalid",
      company: RUN_COMPANY,
    });
    await query("update public.sales set disabled = true where user_id = $1", [
      DISABLED,
    ]);

    expect(await filesSeenBy(SAM)).toEqual([file.id]);
    expect(await filesSeenBy(RUNNER)).toEqual([runFile.id]);
    expect(await filesSeenBy(DISABLED)).toEqual([]);
    expect(await filesSeenBy(NON_MEMBER)).toEqual([]);
    await become("anon");
    expect(await attemptSql("select id from public.crm_files")).toMatchObject({
      code: "42501",
    });
    await become("service_role");
    expect(
      await query("select fixture_run_id from public.crm_files order by 1"),
    ).toEqual([{ fixture_run_id: RUN }, { fixture_run_id: null }]);
    expect(await attemptSql("select name from public.crm_files")).toMatchObject(
      { code: "42501" },
    );
  });

  it.each(["anon", "authenticated", "service_role"])(
    "gives %s no way to write a file link",
    async (role) => {
      await attach();
      await become(role, role === "authenticated" ? RILEY : undefined);

      for (const write of [
        "insert into public.crm_files default values",
        "update public.crm_files set agreement_state = 'none'",
        "delete from public.crm_files",
        "truncate public.crm_files",
        "select nextval('public.crm_files_id_seq')",
        `select crm_private.attach_crm_file(1, '', ${COMPANY}, null, null, '', '', '', '')`,
      ])
        expect({ write, ...(await attemptSql(write)) }).toMatchObject({
          write,
          code: "42501",
          message: expect.stringMatching(/^permission denied/),
        });
    },
  );

  describe("remove_crm_file", () => {
    const AS_RUNNER = {
      actor: RUNNER,
      account: "runner@example.invalid",
      company: RUN_COMPANY,
    };
    const NOT_FOUND = { code: "P0002", hint: "crm_file_not_found" };
    const remove = (id: unknown) => `select public.remove_crm_file(${id})`;

    const storedFiles = async () => {
      await database.exec("reset role");
      return (await query("select id from public.crm_files order by id")).map(
        ({ id }) => id,
      );
    };

    it("removes only the link", async () => {
      const file = await attach({ deal: DEAL, contact: CONTACT });
      const kept = await attach({ fileId: "synthetic-file-2" });
      await query(
        `insert into public.crm_company_drive_folders
           (company_id, google_file_id, owner_account_id, created_by_sales_id)
         values ($1, 'synthetic-folder-1', $2, $3)`,
        [COMPANY, await toAccountId(RILEY_EMAIL), await salesIdOf(RILEY)],
      );
      const neighbours = () =>
        query(`
          select
            (select jsonb_agg(row order by row.id) from public.companies as row) as companies,
            (select jsonb_agg(row order by row.id) from public.deals as row) as deals,
            (select jsonb_agg(row order by row.id) from public.contacts as row) as contacts,
            (select jsonb_agg(row order by row.id) from public.crm_company_drive_folders as row) as folders,
            (select jsonb_agg(row order by row.account_id) from public.crm_google_accounts as row) as accounts
        `);
      const before = await neighbours();
      expect(before[0].folders).toHaveLength(1);

      await become("authenticated", SAM);
      await database.exec(remove(file.id));

      expect(await storedFiles()).toEqual([kept.id]);
      expect(await neighbours()).toEqual(before);
    });

    it("refuses agents, disabled members and people outside the CRM", async () => {
      const file = await attach();
      await query(
        "update public.sales set disabled = true where user_id = $1",
        [DISABLED],
      );
      const expectRefused = async (
        userId: string,
        appMetadata?: Record<string, string>,
      ) => {
        await become("authenticated", userId, appMetadata);
        expect(await attemptSql(remove(file.id))).toMatchObject({
          code: "42501",
          hint: "crm_file_actor_forbidden",
        });
      };

      await expectRefused(AGENT);
      await expectRefused(DISABLED);
      await expectRefused(NON_MEMBER);
      for (const key of ["actor_type", "crm_role"]) {
        await expectRefused(SAM, { [key]: "agent" });
        await database.exec("reset role");
        await query(
          "update auth.users set raw_app_meta_data = $1 where id = $2",
          [{ [key]: "agent" }, RILEY],
        );
        await expectRefused(RILEY);
      }

      expect(await storedFiles()).toEqual([file.id]);
    });

    it("keeps fixture runs apart", async () => {
      const file = await attach();
      const runFile = await attach(AS_RUNNER);

      await become("authenticated", RUNNER);
      expect(await attemptSql(remove(file.id))).toMatchObject(NOT_FOUND);
      await become("authenticated", SAM);
      expect(await attemptSql(remove(runFile.id))).toMatchObject(NOT_FOUND);
      expect(await storedFiles()).toEqual([file.id, runFile.id]);

      await become("authenticated", RUNNER);
      await database.exec(remove(runFile.id));
      expect(await storedFiles()).toEqual([file.id]);
    });

    it("reports a missing or already removed file", async () => {
      const file = await attach();
      await become("authenticated", RILEY);
      await database.exec(remove(file.id));

      for (const id of [file.id, -1, null])
        expect(await attemptSql(remove(id))).toMatchObject(NOT_FOUND);
    });

    it.each(["anon", "service_role"])("gives %s no access", async (role) => {
      const file = await attach();
      await become(role);

      expect(await attemptSql(remove(file.id))).toMatchObject({
        code: "42501",
        message: "permission denied for function remove_crm_file",
      });
    });
  });

  describe("set_crm_file_agreement", () => {
    const FORBIDDEN = { code: "42501", hint: "crm_file_actor_forbidden" };
    const NOT_FOUND = { code: "P0002", hint: "crm_file_not_found" };
    const set = (id: unknown, state: string | null) =>
      `select public.set_crm_file_agreement(${id}, ${state === null ? "null" : `'${state}'`})`;

    const agreementOf = async (id: unknown) => {
      await database.exec("reset role");
      const [agreement] = await query(
        `select agreement_state, agreement_set_by_sales_id, agreement_set_at
         from public.crm_files where id = $1`,
        [id],
      );
      return agreement;
    };

    const UNSET = {
      agreement_state: "none",
      agreement_set_by_sales_id: null,
      agreement_set_at: null,
    };

    it("records who set each state and clears both when none", async () => {
      const file = await attach();
      const samId = await salesIdOf(SAM);

      for (const state of ["draft", "waiting", "signed"]) {
        await become("authenticated", SAM);
        await database.exec(set(file.id, state));
        expect(await agreementOf(file.id)).toEqual({
          agreement_state: state,
          agreement_set_by_sales_id: samId,
          agreement_set_at: expect.any(Date),
        });
      }

      const signed = await agreementOf(file.id);
      await become("authenticated", RILEY);
      await database.exec(set(file.id, "signed"));
      expect(await agreementOf(file.id)).toEqual(signed);

      await become("authenticated", RILEY);
      await database.exec(set(file.id, "none"));
      expect(await agreementOf(file.id)).toEqual(UNSET);
    });

    it("leaves the deal, its stage and the other files unchanged", async () => {
      await query(
        "update public.deals set stage = 'in-discussion' where id = $1",
        [DEAL],
      );
      const file = await attach({ deal: DEAL });
      const other = await attach({ fileId: "synthetic-file-2", deal: DEAL });
      const deals = () =>
        query(
          "select jsonb_agg(deal order by deal.id) as rows from public.deals as deal",
        );
      const before = await deals();

      await become("authenticated", SAM);
      await database.exec(set(file.id, "signed"));

      expect(await agreementOf(file.id)).toMatchObject({
        agreement_state: "signed",
      });
      expect(await agreementOf(other.id)).toEqual(UNSET);
      expect(await deals()).toEqual(before);
      expect(
        await query("select stage from public.deals where id = $1", [DEAL]),
      ).toEqual([{ stage: "in-discussion" }]);
    });

    it("refuses agents, disabled members and people outside the CRM", async () => {
      const file = await attach();
      await query(
        "update public.sales set disabled = true where user_id = $1",
        [DISABLED],
      );
      const expectRefused = async (
        userId: string,
        appMetadata?: Record<string, string>,
      ) => {
        await become("authenticated", userId, appMetadata);
        expect(await attemptSql(set(file.id, "signed"))).toMatchObject(
          FORBIDDEN,
        );
      };

      await expectRefused(AGENT);
      await expectRefused(DISABLED);
      await expectRefused(NON_MEMBER);
      for (const key of ["actor_type", "crm_role"]) {
        await expectRefused(SAM, { [key]: "agent" });
        await database.exec("reset role");
        await query(
          "update auth.users set raw_app_meta_data = $1 where id = $2",
          [{ [key]: "agent" }, RILEY],
        );
        await expectRefused(RILEY);
      }

      expect(await agreementOf(file.id)).toEqual(UNSET);
    });

    it("keeps fixture runs apart", async () => {
      const file = await attach();
      const runFile = await attach({
        actor: RUNNER,
        account: "runner@example.invalid",
        company: RUN_COMPANY,
      });

      await become("authenticated", RUNNER);
      expect(await attemptSql(set(file.id, "signed"))).toMatchObject(NOT_FOUND);
      await become("authenticated", SAM);
      expect(await attemptSql(set(runFile.id, "signed"))).toMatchObject(
        NOT_FOUND,
      );
      expect(await agreementOf(file.id)).toEqual(UNSET);
      expect(await agreementOf(runFile.id)).toEqual(UNSET);

      await become("authenticated", RUNNER);
      await database.exec(set(runFile.id, "signed"));
      expect(await agreementOf(runFile.id)).toMatchObject({
        agreement_state: "signed",
        agreement_set_by_sales_id: await salesIdOf(RUNNER),
      });
    });

    it("refuses an unknown state", async () => {
      const file = await attach();
      await become("authenticated", RILEY);

      for (const state of ["won", "", "Signed", null])
        expect(await attemptSql(set(file.id, state))).toMatchObject({
          code: "22023",
          hint: "crm_file_agreement_invalid",
        });

      expect(await agreementOf(file.id)).toEqual(UNSET);
    });

    it("reports a missing file", async () => {
      await become("authenticated", RILEY);

      for (const id of [-1, null])
        expect(await attemptSql(set(id, "signed"))).toMatchObject(NOT_FOUND);
    });

    it.each(["anon", "service_role"])("gives %s no access", async (role) => {
      const file = await attach();
      await become(role);

      expect(await attemptSql(set(file.id, "signed"))).toMatchObject({
        code: "42501",
        message: "permission denied for function set_crm_file_agreement",
      });
    });
  });

  describe("merging contacts", () => {
    const move = (loser: number, winner: number) =>
      `select crm_private.move_crm_files(${loser}, ${winner})`;

    it.each([
      ["authenticated", SAM],
      ["service_role", undefined],
    ])("moves the file to the kept contact as %s", async (role, userId) => {
      await attach({ contact: CONTACT });
      await become(role, userId);

      await database.exec(
        `select public.merge_contacts(${CONTACT}, ${KEPT_CONTACT})`,
      );

      await database.exec("reset role");
      expect(await contactOfFile()).toBe(KEPT_CONTACT);
    });

    it("refuses a caller outside the contacts' scope and ignores a contact merged with itself", async () => {
      await attach({ contact: CONTACT });

      for (const [role, userId, loser, winner] of [
        ["authenticated", SAM, CONTACT, RUN_CONTACT],
        ["authenticated", RUNNER, CONTACT, KEPT_CONTACT],
        ["authenticated", NON_MEMBER, CONTACT, CONTACT],
        ["service_role", undefined, CONTACT, RUN_CONTACT],
        ["anon", undefined, CONTACT, CONTACT],
      ] as const) {
        await become(role, userId);
        expect(await attemptSql(move(loser, winner))).toMatchObject({
          code: "42501",
        });
      }
      await become("authenticated", SAM);
      await database.exec(move(CONTACT, CONTACT));
      await database.exec("reset role");
      expect(await contactOfFile()).toBe(CONTACT);
    });
  });

  describe("crm_company_drive_folders", () => {
    const FOLDER_ID = "synthetic-folder-1";
    const OTHER_FOLDER_ID = "synthetic-folder-2";
    const FOLDER_LINK = `https://drive.google.com/drive/folders/${FOLDER_ID}`;
    const AS_SAM = { actor: SAM, account: SAM_EMAIL };
    const AS_RUNNER = {
      actor: RUNNER,
      account: "runner@example.invalid",
      company: RUN_COMPANY,
    };

    interface FolderCall {
      actor?: string;
      account?: string;
      company?: number;
      fileId?: string | null;
      link?: string | null;
    }

    const accessArgs = async ({
      actor = RILEY,
      account = RILEY_EMAIL,
      company = COMPANY,
    }: FolderCall) => [
      await salesIdOf(actor),
      await toAccountId(account),
      company,
    ];

    const reserve = async (call: FolderCall = {}) => {
      const { fileId = FOLDER_ID } = call;
      const [folder] = await query(
        "select * from crm_private.reserve_company_drive_folder($1, $2, $3, $4)",
        [...(await accessArgs(call)), fileId],
      );
      return folder;
    };

    const complete = async (call: FolderCall = {}) => {
      const { fileId = FOLDER_ID, link = FOLDER_LINK } = call;
      const [folder] = await query(
        "select * from crm_private.complete_company_drive_folder($1, $2, $3, $4, $5)",
        [...(await accessArgs(call)), fileId, link],
      );
      return folder;
    };

    const readContext = async (call: FolderCall = {}) => {
      const [{ context }] = await query(
        "select crm_private.get_company_drive_folder_context($1, $2, $3) as context",
        await accessArgs(call),
      );
      return context;
    };

    const storedFolders = () =>
      query("select * from public.crm_company_drive_folders order by id");

    const insertFolder = (columns: Record<string, string>) => {
      const row = {
        company_id: `${COMPANY}`,
        google_file_id: `'${FOLDER_ID}'`,
        owner_account_id:
          "(select min(account_id) from public.crm_google_accounts)",
        created_by_sales_id: "(select min(id) from public.sales)",
        ...columns,
      };
      return `insert into public.crm_company_drive_folders (${Object.keys(row)})
        values (${Object.values(row)})`;
    };

    it("keeps one folder per company in each fixture scope", async () => {
      await database.exec(insertFolder({}));
      await database.exec(insertFolder({ fixture_run_id: `'${RUN}'` }));

      for (const scope of ["null", `'${RUN}'`])
        expect(
          await attemptSql(
            insertFolder({
              google_file_id: `'${OTHER_FOLDER_ID}'`,
              fixture_run_id: scope,
            }),
          ),
        ).toMatchObject({ code: "23505" });
      expect(await storedFolders()).toHaveLength(2);
    });

    it.each([
      ["a created folder without a link", { status: "'created'" }],
      ["a pending folder with a link", { web_view_link: `'${FOLDER_LINK}'` }],
      ["an unknown status", { status: "'lost'" }],
      ["a malformed folder ID", { google_file_id: "'short/../x'" }],
      ...[
        "https://example.invalid/x",
        "http://drive.google.com/x",
        "https://drive.google.com.evil.invalid/x",
        "https://drive.google.com@evil.invalid/x",
        "https://drive.google.com/",
        FOLDER_LINK.padEnd(1201, "x"),
      ].map((link): [string, Record<string, string>] => [
        `the link ${link.slice(0, 50)}`,
        { status: "'created'", web_view_link: `'${link}'` },
      ]),
    ] satisfies [string, Record<string, string>][])(
      "refuses %s on the table itself",
      async (_name, columns) => {
        expect(await attemptSql(insertFolder(columns))).toMatchObject({
          code: "23514",
        });
      },
    );

    it.each(["docs", "drive"])(
      "accepts a created folder with a %s.google.com link",
      async (host) => {
        const link = `https://${host}.google.com/folders/${FOLDER_ID}`;

        await database.exec(
          insertFolder({ status: "'created'", web_view_link: `'${link}'` }),
        );

        expect(await storedFolders()).toMatchObject([{ web_view_link: link }]);
      },
    );

    it("shows a member only the folders of their own fixture scope", async () => {
      const folder = await reserve();
      const runFolder = await reserve(AS_RUNNER);
      await query(
        "update public.sales set disabled = true where user_id = $1",
        [DISABLED],
      );
      const foldersSeenBy = async (userId: string) => {
        await become("authenticated", userId);
        const folders = await storedFolders();
        await database.exec("reset role");
        return folders.map(({ id }) => id);
      };

      expect(await foldersSeenBy(SAM)).toEqual([folder.id]);
      expect(await foldersSeenBy(RUNNER)).toEqual([runFolder.id]);
      expect(await foldersSeenBy(DISABLED)).toEqual([]);
      expect(await foldersSeenBy(NON_MEMBER)).toEqual([]);
      await become("anon");
      expect(
        await attemptSql("select id from public.crm_company_drive_folders"),
      ).toMatchObject({ code: "42501" });
      await become("service_role");
      expect(
        await query(
          "select fixture_run_id from public.crm_company_drive_folders order by 1",
        ),
      ).toEqual([{ fixture_run_id: RUN }, { fixture_run_id: null }]);
      expect(
        await attemptSql(
          "select google_file_id from public.crm_company_drive_folders",
        ),
      ).toMatchObject({ code: "42501" });
    });

    it.each(["anon", "authenticated", "service_role"])(
      "gives %s no way to write a Drive folder or call its functions",
      async (role) => {
        await reserve();
        await become(role, role === "authenticated" ? RILEY : undefined);

        for (const statement of [
          "insert into public.crm_company_drive_folders default values",
          "update public.crm_company_drive_folders set status = 'pending'",
          "delete from public.crm_company_drive_folders",
          "truncate public.crm_company_drive_folders",
          "select nextval('public.crm_company_drive_folders_id_seq')",
          `select crm_private.verify_drive_company_access(1, '', ${COMPANY})`,
          `select crm_private.get_company_drive_folder_context(1, '', ${COMPANY})`,
          `select crm_private.reserve_company_drive_folder(1, '', ${COMPANY}, '')`,
          `select crm_private.complete_company_drive_folder(1, '', ${COMPANY}, '', '')`,
        ])
          expect({ statement, ...(await attemptSql(statement)) }).toMatchObject(
            {
              statement,
              code: "42501",
              message: expect.stringMatching(/^permission denied/),
            },
          );
      },
    );

    it("reserves one pending folder and returns it again for another ID or account", async () => {
      const first = await reserve();

      expect(first).toMatchObject({
        company_id: COMPANY,
        google_file_id: FOLDER_ID,
        owner_account_id: await toAccountId(RILEY_EMAIL),
        status: "pending",
        web_view_link: null,
        created_by_sales_id: await salesIdOf(RILEY),
        created_at: expect.any(Date),
        fixture_run_id: null,
      });
      expect(await reserve()).toEqual(first);
      expect(await reserve({ fileId: OTHER_FOLDER_ID })).toEqual(first);
      expect(await reserve({ ...AS_SAM, fileId: OTHER_FOLDER_ID })).toEqual(
        first,
      );
      expect(await storedFolders()).toEqual([first]);
    });

    it("reserves a separate folder for another company and for a fixture run", async () => {
      const first = await reserve();

      const other = await reserve({ company: OTHER_COMPANY });
      const run = await reserve(AS_RUNNER);

      expect(run).toMatchObject({ fixture_run_id: RUN });
      expect(await storedFolders()).toEqual([first, other, run]);
    });

    it.each([
      ["reserve", reserve],
      ["complete", complete],
      ["context", readContext],
    ] as const)(
      "refuses %s for an agent, a disabled member, another person's account and a company outside the scope",
      async (_name, call) => {
        const actor = { code: "42501", hint: "crm_file_actor_forbidden" };
        const account = { code: "42501", hint: "crm_file_account_forbidden" };
        const company = { code: "P0002", hint: "crm_file_company_not_found" };
        await query(
          "update public.sales set disabled = true where user_id = $1",
          [DISABLED],
        );

        for (const [access, refusal] of [
          [{ actor: AGENT, account: "agent@example.invalid" }, actor],
          [{ actor: DISABLED, account: "disabled@example.invalid" }, actor],
          [{ account: SAM_EMAIL }, account],
          [{ company: RUN_COMPANY }, company],
          [{ ...AS_RUNNER, company: COMPANY }, company],
          [{ company: 999 }, company],
        ] as const)
          expect(await attempt(() => call(access))).toMatchObject(refusal);
        await query(
          "update public.crm_google_accounts set status = 'reconnect_needed', capabilities = '{}' where account_email = $1",
          [RILEY_EMAIL],
        );
        expect(await attempt(() => call())).toMatchObject(account);
        expect(await storedFolders()).toEqual([]);
      },
    );

    it("takes one lock per company for both reserving and completing", async () => {
      await database.exec(
        insertFolder({
          owner_account_id: `'${await toAccountId(RILEY_EMAIL)}'`,
        }),
      );
      const locksOf = async (work: () => Promise<unknown>) => {
        await database.exec("savepoint locks");
        await work();
        const locks = await query(
          "select classid, objid from pg_locks where locktype = 'advisory' and granted",
        );
        await database.exec("rollback to savepoint locks");
        return locks;
      };

      const reserving = await locksOf(reserve);
      const completing = await locksOf(complete);
      const otherCompany = await locksOf(() =>
        reserve({ company: OTHER_COMPANY }),
      );

      expect(reserving).toHaveLength(1);
      expect(completing).toEqual(reserving);
      expect(otherCompany).toHaveLength(1);
      expect(otherCompany).not.toEqual(reserving);
    });

    it("completes the reserved folder for its owner", async () => {
      const reserved = await reserve();

      const completed = await complete();

      expect(completed).toEqual({
        ...reserved,
        status: "created",
        web_view_link: FOLDER_LINK,
      });
      expect(await storedFolders()).toEqual([completed]);
    });

    it("refuses completion by another account, for another ID or without a reservation", async () => {
      const reserved = await reserve();

      expect(await attempt(() => complete(AS_SAM))).toMatchObject({
        code: "42501",
        hint: "crm_folder_pending_other_account",
      });
      for (const fileId of [OTHER_FOLDER_ID, null])
        expect(await attempt(() => complete({ fileId }))).toMatchObject({
          code: "22023",
          hint: "crm_folder_mismatch",
        });
      expect(
        await attempt(() => complete({ company: OTHER_COMPANY })),
      ).toMatchObject({ code: "P0002", hint: "crm_folder_not_found" });
      expect(await storedFolders()).toEqual([reserved]);
    });

    it("returns a created folder unchanged when it is completed or reserved again", async () => {
      await reserve();
      const created = await complete();

      expect(await complete({ link: `${FOLDER_LINK}?usp=other` })).toEqual(
        created,
      );
      expect(await complete(AS_SAM)).toEqual(created);
      expect(await reserve({ ...AS_SAM, fileId: OTHER_FOLDER_ID })).toEqual(
        created,
      );
      expect(await storedFolders()).toEqual([created]);
    });

    it("hides a refused folder ID or link", async () => {
      const invalid = {
        code: "22023",
        message: "invalid drive folder row",
        hint: "crm_folder_invalid",
      };
      const refusedIds = ["SYNTH-SECRET/../x", null];
      const errors = [];
      for (const fileId of refusedIds)
        errors.push(await attempt(() => reserve({ fileId })));
      const reserved = await reserve();
      for (const fileId of refusedIds)
        errors.push(await attempt(() => reserve({ fileId })));
      for (const link of ["https://example.invalid/SYNTH-SECRET", null])
        errors.push(await attempt(() => complete({ link })));

      expect(errors).toHaveLength(6);
      for (const error of errors) {
        expect(error).toMatchObject(invalid);
        expect(JSON.stringify(error)).not.toMatch(
          /SYNTH-SECRET|synthetic-folder|example\.invalid/,
        );
      }
      expect(await storedFolders()).toEqual([reserved]);
    });

    it("returns the company name and folder without its fixture scope", async () => {
      expect(await readContext()).toEqual({
        company_name: "Summit Ortho",
        folder: null,
      });

      const { id } = await reserve();

      const context = await readContext(AS_SAM);
      expect(context).toMatchObject({
        company_name: "Summit Ortho",
        folder: { id, google_file_id: FOLDER_ID, status: "pending" },
      });
      expect(context).not.toHaveProperty("folder.fixture_run_id");
    });
  });
});
