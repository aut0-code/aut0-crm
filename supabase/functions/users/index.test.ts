// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const { store, supabaseAdmin, createSalesRlsClient } = vi.hoisted(() => {
  const store = {
    actorUserId: "",
    lookedUpUserIds: [] as string[],
    sales: [] as Row[],
    user_invitations: [] as Row[],
    authUsers: {} as Record<string, Row>,
    invitedEmails: [] as string[],
  };

  const from = (
    table: "sales" | "user_invitations",
    isVisible: (row: Row) => boolean = () => true,
  ) => {
    const filters: ((row: Row) => boolean)[] = [isVisible];
    let patch: Row | undefined;
    const run = () => {
      const isMatch = (row: Row) => filters.every((filter) => filter(row));
      const data = store[table]
        .filter(isMatch)
        .map((row) => ({ ...row, ...patch }));
      if (patch) {
        store[table] = store[table].map((row) =>
          isMatch(row) ? { ...row, ...patch } : row,
        );
      }
      return { data, error: null };
    };
    const query = {
      select: () => query,
      limit: () => query,
      eq: (column: string, value: unknown) => {
        filters.push((row) => String(row[column]) === String(value));
        return query;
      },
      neq: (column: string, value: unknown) => {
        filters.push((row) => String(row[column]) !== String(value));
        return query;
      },
      contains: (column: string, value: string) => {
        filters.push((row) =>
          JSON.parse(value).every((item: unknown) =>
            (row[column] as unknown[]).includes(item),
          ),
        );
        return query;
      },
      update: (values: Row) => {
        patch = values;
        return query;
      },
      insert: async (row: Row) => {
        store[table] = [...store[table], row];
        return { data: null, error: null };
      },
      order: () => query,
      maybeSingle: () => query.single(),
      single: async () => ({ data: run().data[0] ?? null, error: null }),
      then: (resolve: (result: ReturnType<typeof run>) => unknown) =>
        Promise.resolve(run()).then(resolve),
    };
    return query;
  };

  const runOnAuthUserCreatedTrigger = (user: Row, metadata: Row) => {
    store.sales = [
      ...store.sales,
      {
        id: 100,
        user_id: user.id,
        email: user.email,
        ...metadata,
        secondary_emails: [],
        administrator: false,
        disabled: false,
        fixture_run_id: null,
      },
    ];
  };

  const runOnAuthUserUpdatedTrigger = ({ id, email, user_metadata }: Row) => {
    const { first_name = "Pending", last_name = "Pending" } =
      user_metadata as Row;
    store.sales = store.sales.map((sale) =>
      sale.user_id === id ? { ...sale, first_name, last_name, email } : sale,
    );
  };

  const createSalesRlsClient = (
    _url: string,
    key: string,
    options: { global: { headers: { Authorization: string } } },
  ) => {
    const { Authorization } = options.global.headers;
    const caller = store.sales.find(
      ({ user_id }) =>
        key === "publishable-key" && Authorization === `Bearer ${user_id}`,
    );
    return {
      from: (table: "sales") =>
        from(
          table,
          (row) =>
            caller !== undefined &&
            (row.user_id === caller.user_id ||
              (row.fixture_run_id ?? null) === (caller.fixture_run_id ?? null)),
        ),
    };
  };

  const admin = {
    getUserById: async (id: string) => {
      store.lookedUpUserIds = [...store.lookedUpUserIds, id];
      const user = store.authUsers[id];
      return user
        ? { data: { user }, error: null }
        : { data: { user: null }, error: { code: "user_not_found" } };
    },
    createUser: async ({ id, email, user_metadata }: Row) => {
      const user = { id, email, app_metadata: {} };
      store.authUsers = { ...store.authUsers, [id as string]: user };
      runOnAuthUserCreatedTrigger(user, user_metadata as Row);
      return { data: { user }, error: null };
    },
    inviteUserByEmail: async (email: string) => {
      store.invitedEmails = [...store.invitedEmails, email];
      return { error: null };
    },
    updateUserById: async (id: string, attributes: Row) => {
      const { user_metadata, ...changes } = JSON.parse(
        JSON.stringify(attributes),
      );
      const previous = store.authUsers[id];
      const user = {
        ...previous,
        ...changes,
        user_metadata: { ...(previous.user_metadata as Row), ...user_metadata },
      };
      store.authUsers = { ...store.authUsers, [id]: user };
      runOnAuthUserUpdatedTrigger(user);
      return { data: { user }, error: null };
    },
  };

  return {
    store,
    createSalesRlsClient,
    supabaseAdmin: {
      from: (table: "sales" | "user_invitations") => from(table),
      auth: { admin },
    },
  };
});

vi.mock("jsr:@supabase/functions-js/edge-runtime.d.ts", () => ({}));
vi.mock("../_shared/supabaseAdmin.ts", () => ({ supabaseAdmin }));
vi.mock("jsr:@supabase/supabase-js@2", () => ({
  createClient: createSalesRlsClient,
}));
vi.mock("../_shared/authentication.ts", async () => {
  const { createMembershipLookup, respondWithPrincipal } =
    await import("../_shared/principal.ts");
  type Next = (req: Request, extra?: unknown) => Promise<Response>;
  const lookup = createMembershipLookup({
    findSale: async (userId) =>
      (store.sales.find(({ user_id }) => user_id === userId) as never) ?? null,
    findAuthUser: async (userId) => (store.authUsers[userId] as never) ?? null,
  });
  return {
    AuthMiddleware: (req: Request, next: Next) => next(req),
    UserMiddleware: (req: Request, next: Next) =>
      next(req, store.authUsers[store.actorUserId]),
    PrincipalMiddleware:
      (action: "read") => (req: Request, user: { id: string }, next: Next) =>
        respondWithPrincipal(
          { userId: user.id, client: "web" },
          lookup,
          action,
          (principal) => next(req, principal),
        ),
  };
});

const buildSale = (id: number, overrides: Row = {}): Row => ({
  id,
  user_id: `user-${id}`,
  email: `sale-${id}@example.test`,
  first_name: "Sale",
  last_name: String(id),
  secondary_emails: [],
  administrator: false,
  disabled: false,
  fixture_run_id: null,
  ...overrides,
});

const ORDINARY_ADMIN = buildSale(10, { administrator: true });
const ORDINARY_OWNER = buildSale(11, { administrator: true });
const ORDINARY_MEMBER = buildSale(12);
const FIXTURE_ADMIN = buildSale(42, {
  administrator: true,
  fixture_run_id: "run-alpha",
});
const FIXTURE_MEMBER = buildSale(43, { fixture_run_id: "run-alpha" });
const { fixture_run_id: _omitted, ...UNMARKED_ADMIN } = buildSale(44, {
  administrator: true,
});

const NON_WORKSPACE_ADMINS = [
  { actor: "a fixture-run administrator", sale: FIXTURE_ADMIN },
  { actor: "a fixture-run member", sale: FIXTURE_MEMBER },
  { actor: "an ordinary member", sale: ORDINARY_MEMBER },
  { actor: "an administrator without a loaded marker", sale: UNMARKED_ADMIN },
];

let handler: (req: Request) => Promise<Response>;
let env: Record<string, string>;

const send = (actor: Row, method: "GET" | "POST" | "PATCH", body?: Row) => {
  store.actorUserId = actor.user_id as string;
  return handler(
    new Request("http://localhost/functions/v1/users", {
      method,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${actor.user_id}`,
      },
      body: body && JSON.stringify(body),
    }),
  );
};

const findSale = (id: unknown) => store.sales.find((sale) => sale.id === id);

const readRecords = () => {
  const {
    actorUserId: _actorUserId,
    lookedUpUserIds: _lookedUpUserIds,
    ...records
  } = store;
  return structuredClone(records);
};

describe("users", () => {
  beforeEach(async () => {
    vi.resetModules();
    store.sales = [
      ORDINARY_ADMIN,
      ORDINARY_OWNER,
      ORDINARY_MEMBER,
      FIXTURE_ADMIN,
      FIXTURE_MEMBER,
      UNMARKED_ADMIN,
    ];
    store.user_invitations = [];
    store.invitedEmails = [];
    store.lookedUpUserIds = [];
    store.authUsers = Object.fromEntries(
      store.sales.map(({ user_id, email, first_name, last_name }) => [
        user_id as string,
        {
          id: user_id,
          email,
          app_metadata: {},
          user_metadata: { first_name, last_name },
          last_sign_in_at: "2026-12-01T00:00:00Z",
        },
      ]),
    );
    env = {
      SUPABASE_URL: "http://127.0.0.1:54341",
      SB_PUBLISHABLE_KEY: "publishable-key",
    };
    vi.stubGlobal("Deno", {
      env: { get: (name: string) => env[name] },
      serve: (serveHandler: typeof handler) => {
        handler = serveHandler;
      },
    });
    await import("./index.ts");
  });

  const invitation = {
    email: "invitee@example.test",
    password: "synthetic-password",
    first_name: "New",
    last_name: "Invitee",
    administrator: true,
    disabled: true,
  };

  it.each(NON_WORKSPACE_ADMINS)(
    "refuses an invitation from $actor and creates nothing",
    async ({ sale }) => {
      const before = readRecords();

      const response = await send(sale, "POST", invitation);

      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({
        message: "Not Authorized",
      });
      expect(readRecords()).toEqual(before);
    },
  );

  it.each(NON_WORKSPACE_ADMINS)(
    "refuses to let $actor demote and disable an ordinary owner",
    async ({ sale }) => {
      const before = readRecords();

      const response = await send(sale, "PATCH", {
        sales_id: ORDINARY_OWNER.id,
        administrator: false,
        disabled: true,
      });

      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({
        message: "Not Authorized",
      });
      expect(readRecords()).toEqual(before);
    },
  );

  it("refuses to let a fixture-run administrator change a sale of the same run", async () => {
    const before = readRecords();

    const response = await send(FIXTURE_ADMIN, "PATCH", {
      sales_id: FIXTURE_MEMBER.id,
      administrator: true,
      disabled: true,
    });

    expect(response.status).toBe(401);
    expect(readRecords()).toEqual(before);
  });

  it("answers a non-administrator the same way whether or not the target exists", async () => {
    const response = await send(FIXTURE_ADMIN, "PATCH", { sales_id: 999 });

    expect(response.status).toBe(401);
  });

  it.each([{ sales_id: 42 }, { sales_id: "42" }])(
    "updates only the profile when a fixture-run administrator patches itself as $sales_id",
    async ({ sales_id }) => {
      const response = await send(FIXTURE_ADMIN, "PATCH", {
        sales_id,
        avatar: "avatar.png",
        administrator: false,
        disabled: true,
      });

      expect(response.status).toBe(200);
      expect(findSale(42)).toEqual({ ...FIXTURE_ADMIN, avatar: "avatar.png" });
      expect(store.authUsers["user-42"]).not.toHaveProperty("ban_duration");
    },
  );

  it("lets an ordinary administrator invite a user with a status", async () => {
    const response = await send(ORDINARY_ADMIN, "POST", invitation);

    expect(response.status).toBe(200);
    expect(store.invitedEmails).toEqual([invitation.email]);
    expect(findSale(100)).toMatchObject({
      email: invitation.email,
      administrator: true,
      disabled: true,
    });
  });

  it("lets an ordinary administrator promote and disable another sale, then undo it", async () => {
    const disabling = await send(ORDINARY_ADMIN, "PATCH", {
      sales_id: ORDINARY_MEMBER.id,
      administrator: true,
      disabled: true,
    });

    expect(disabling.status).toBe(200);
    expect(findSale(12)).toMatchObject({ administrator: true, disabled: true });
    expect(store.authUsers["user-12"].ban_duration).toBe("87600h");

    const enabling = await send(ORDINARY_ADMIN, "PATCH", {
      sales_id: ORDINARY_MEMBER.id,
      administrator: false,
      disabled: false,
    });

    expect(enabling.status).toBe(200);
    expect(findSale(12)).toMatchObject({
      administrator: false,
      disabled: false,
    });
    expect(store.authUsers["user-12"].ban_duration).toBe("none");
  });

  it("changes only the access state when an administrator sends only disabled", async () => {
    await send(ORDINARY_MEMBER, "PATCH", {
      sales_id: ORDINARY_MEMBER.id,
      first_name: "Updated",
      last_name: "Name",
      email: "updated@example.test",
    });
    await send(ORDINARY_OWNER, "PATCH", {
      sales_id: ORDINARY_MEMBER.id,
      administrator: true,
      disabled: false,
    });

    const response = await send(ORDINARY_ADMIN, "PATCH", {
      sales_id: ORDINARY_MEMBER.id,
      disabled: true,
    });

    expect(response.status).toBe(200);
    const revoked = {
      ...ORDINARY_MEMBER,
      first_name: "Updated",
      last_name: "Name",
      email: "updated@example.test",
      administrator: true,
      disabled: true,
    };
    expect((await response.json()).data).toEqual(revoked);
    expect(findSale(12)).toEqual(revoked);
    expect(store.authUsers["user-12"].ban_duration).toBe("87600h");
  });

  const setMetadata = (sale: Row, app_metadata: Row) => {
    const id = sale.user_id as string;
    store.authUsers = {
      ...store.authUsers,
      [id]: { ...store.authUsers[id], app_metadata },
    };
  };

  const AGENT_METADATA = {
    crm_role: "agent",
    crm_agent_id: "synthetic-agent",
    crm_scopes: ["crm:read", "crm:edit"],
  };

  describe("roster", () => {
    it("shows an ordinary member the visible people with their status and approver flag", async () => {
      setMetadata(ORDINARY_OWNER, { crm_role: "approver" });
      store.sales = store.sales.map((sale) =>
        sale.id === ORDINARY_ADMIN.id ? { ...sale, disabled: true } : sale,
      );

      const response = await send(ORDINARY_MEMBER, "GET");

      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const { members } = (await response.json()).data;
      expect(
        members.map(({ saleId, status, isApprover }: Row) => [
          saleId,
          status,
          isApprover,
        ]),
      ).toEqual([
        [10, "revoked", false],
        [11, "active", true],
        [12, "active", false],
        [44, "active", false],
      ]);
    });

    it("lists and looks up only the rows the caller's own token can read", async () => {
      const response = await send(FIXTURE_MEMBER, "GET");

      const { members } = (await response.json()).data;
      expect(members.map(({ saleId }: Row) => saleId)).toEqual([42, 43]);
      expect(store.lookedUpUserIds.toSorted()).toEqual(["user-42", "user-43"]);
    });

    it("shows a person invited without delivery as invited", async () => {
      env.CRM_INVITE_DELIVERY = "none";
      await send(ORDINARY_ADMIN, "POST", {
        ...invitation,
        email: "invitee@example.invalid",
        disabled: false,
      });

      const response = await send(ORDINARY_MEMBER, "GET");

      const { members } = (await response.json()).data;
      expect(members).toContainEqual({
        saleId: 100,
        firstName: "New",
        lastName: "Invitee",
        email: "invitee@example.invalid",
        administrator: true,
        isApprover: false,
        status: "invited",
      });
    });

    it("refuses a disabled member", async () => {
      store.sales = store.sales.map((sale) =>
        sale.id === ORDINARY_MEMBER.id ? { ...sale, disabled: true } : sale,
      );

      const response = await send(ORDINARY_MEMBER, "GET");

      expect(response.status).toBe(403);
      expect(store.lookedUpUserIds).toEqual([]);
    });
  });

  it.each([
    { method: "GET" as const, metadata: AGENT_METADATA },
    { method: "GET" as const, metadata: { actor_type: "agent" } },
    { method: "POST" as const, metadata: AGENT_METADATA },
    { method: "PATCH" as const, metadata: AGENT_METADATA },
  ])(
    "refuses $method from an agent account with $metadata and changes nothing",
    async ({ method, metadata }) => {
      setMetadata(ORDINARY_ADMIN, metadata);
      const before = readRecords();

      const response = await send(
        ORDINARY_ADMIN,
        method,
        {
          GET: undefined,
          POST: invitation,
          PATCH: { sales_id: ORDINARY_ADMIN.id, first_name: "Renamed" },
        }[method],
      );

      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: "human_required" });
      expect(readRecords()).toEqual(before);
      expect(store.lookedUpUserIds).toEqual([]);
    },
  );

  describe("without invitation delivery", () => {
    const syntheticInvitation = {
      ...invitation,
      email: "invitee@example.invalid",
    };

    beforeEach(() => {
      env.CRM_INVITE_DELIVERY = "none";
    });

    it("creates the invitation and the account but sends no mail", async () => {
      const response = await send(ORDINARY_ADMIN, "POST", syntheticInvitation);

      expect(response.status).toBe(200);
      const sale = findSale(100)!;
      expect(sale).toMatchObject({
        email: syntheticInvitation.email,
        administrator: true,
        disabled: true,
      });
      expect(store.user_invitations).toEqual([{ user_id: sale.user_id }]);
      expect(store.authUsers[sale.user_id as string]).toMatchObject({
        email: syntheticInvitation.email,
      });
      expect(store.invitedEmails).toEqual([]);
    });

    it.each([
      ["another domain", "invitee@example.test", 403],
      ["a subdomain", "invitee@sub.example.invalid", 403],
      ["a longer domain", "invitee@example.invalid.example.test", 403],
      ["a malformed address", "@example.invalid", 400],
      ["two addresses", "a@example.test,b@example.invalid", 400],
      ["no address", undefined, 400],
      ["a non-text address", ["invitee@example.invalid"], 400],
    ])("refuses %s and creates nothing", async (_case, email, status) => {
      const before = readRecords();

      const response = await send(ORDINARY_ADMIN, "POST", {
        ...invitation,
        email,
      });

      expect(response.status).toBe(status);
      expect(readRecords()).toEqual(before);
    });

    it("refuses an unknown delivery setting and creates nothing", async () => {
      env.CRM_INVITE_DELIVERY = "off";
      const before = readRecords();

      const response = await send(ORDINARY_ADMIN, "POST", syntheticInvitation);

      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ code: "config_invalid" });
      expect(readRecords()).toEqual(before);
    });

    it("still refuses a non-administrator and creates nothing", async () => {
      const before = readRecords();

      const response = await send(ORDINARY_MEMBER, "POST", syntheticInvitation);

      expect(response.status).toBe(401);
      expect(readRecords()).toEqual(before);
    });
  });
});
