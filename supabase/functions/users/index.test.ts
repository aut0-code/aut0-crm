// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const { store, supabaseAdmin } = vi.hoisted(() => {
  const store = {
    actorUserId: "",
    sales: [] as Row[],
    user_invitations: [] as Row[],
    authUsers: {} as Record<string, Row>,
    invitedEmails: [] as string[],
  };

  const from = (table: "sales" | "user_invitations") => {
    const filters: ((row: Row) => boolean)[] = [];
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

  const admin = {
    createUser: async ({ id, email, user_metadata }: Row) => {
      const user = { id, email };
      store.authUsers = { ...store.authUsers, [id as string]: user };
      runOnAuthUserCreatedTrigger(user, user_metadata as Row);
      return { data: { user }, error: null };
    },
    inviteUserByEmail: async (email: string) => {
      store.invitedEmails = [...store.invitedEmails, email];
      return { error: null };
    },
    updateUserById: async (id: string, attributes: Row) => {
      const user = { ...store.authUsers[id], ...attributes };
      store.authUsers = { ...store.authUsers, [id]: user };
      return { data: { user }, error: null };
    },
  };

  return { store, supabaseAdmin: { from, auth: { admin } } };
});

vi.mock("jsr:@supabase/functions-js/edge-runtime.d.ts", () => ({}));
vi.mock("../_shared/supabaseAdmin.ts", () => ({ supabaseAdmin }));
vi.mock("../_shared/authentication.ts", () => ({
  AuthMiddleware: (req: Request, next: (req: Request) => unknown) => next(req),
  UserMiddleware: (
    req: Request,
    next: (req: Request, user: { id: string }) => unknown,
  ) => next(req, { id: store.actorUserId }),
}));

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

const send = (actor: Row, method: "POST" | "PATCH", body: Row) => {
  store.actorUserId = actor.user_id as string;
  return handler(
    new Request("http://localhost/functions/v1/users", {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
};

const findSale = (id: unknown) => store.sales.find((sale) => sale.id === id);

const readRecords = () => {
  const { actorUserId: _actorUserId, ...records } = store;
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
    store.authUsers = Object.fromEntries(
      store.sales.map(({ user_id, email }) => [
        user_id as string,
        { id: user_id, email },
      ]),
    );
    vi.stubGlobal("Deno", {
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
});
