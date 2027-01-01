import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type * as Authentication from "./authentication.ts";
import {
  authorizePrincipal,
  derivePrincipal,
  resolvePrincipal,
  withAuthorizedAction,
  type ClientChannel,
  type MembershipLookup,
  type Principal,
  type PrincipalAction,
  type TrustedMembershipRecord,
  type VerifiedIdentity,
} from "./principal";

const CLIENTS: ClientChannel[] = ["web", "mcp"];
const ACTIONS: PrincipalAction[] = ["read", "edit", "approve"];
const LOOKUP_ERROR_TEXT = "SYNTH-DB-DOWN";

const buildHuman = (
  overrides: Record<string, unknown> = {},
): TrustedMembershipRecord => ({
  kind: "human",
  userId: "SYNTH-USER-0001",
  saleId: 1,
  status: "active",
  isApprover: false,
  administrator: false,
  ...overrides,
});

const buildAgent = (
  overrides: Record<string, unknown> = {},
): TrustedMembershipRecord => ({
  kind: "agent",
  userId: "SYNTH-AGENT-0001",
  agentId: "SYNTH-AGENT-ID-0001",
  status: "active",
  scopes: ["crm:read", "crm:edit"],
  ...overrides,
});

const buildLookup = (...records: TrustedMembershipRecord[]) => {
  const recordsByUserId = new Map(records.map((row) => [row.userId, row]));
  return vi.fn<MembershipLookup>(
    async (userId) => recordsByUserId.get(userId) ?? null,
  );
};

const decide = async (
  membership: TrustedMembershipRecord | null,
  client: ClientChannel,
  userId = membership?.userId ?? "SYNTH-UNKNOWN-0001",
) => {
  const lookup = buildLookup(...(membership ? [membership] : []));
  const resolved = await resolvePrincipal({ userId, client }, lookup);
  return ACTIONS.map((action) => {
    const result = authorizePrincipal(resolved, action);
    return result.ok ? "allowed" : result.denial.code;
  });
};

const deriveAgent = (overrides: Record<string, unknown>) => {
  const membership = buildAgent(overrides);
  const result = derivePrincipal(
    { userId: membership.userId, client: "mcp" },
    membership,
  );
  if (!result.ok || result.principal.kind !== "agent") {
    throw new Error(`expected an agent, got ${JSON.stringify(result)}`);
  }
  return result.principal;
};

describe.each(CLIENTS)("principal permissions for the %s client", (client) => {
  it.each<
    [
      description: string,
      membership: TrustedMembershipRecord | null,
      decisions: [read: string, edit: string, approve: string],
    ]
  >([
    [
      "active teammate",
      buildHuman(),
      ["allowed", "allowed", "approval_forbidden"],
    ],
    [
      "administrator who is not a designated approver",
      buildHuman({ administrator: true }),
      ["allowed", "allowed", "approval_forbidden"],
    ],
    [
      "designated approver",
      buildHuman({ isApprover: true }),
      ["allowed", "allowed", "allowed"],
    ],
    [
      "read-only agent",
      buildAgent({ scopes: ["crm:read"] }),
      ["allowed", "scope_denied", "approval_forbidden"],
    ],
    [
      "read and edit agent",
      buildAgent(),
      ["allowed", "allowed", "approval_forbidden"],
    ],
    [
      "revoked approver",
      buildHuman({ status: "revoked", isApprover: true }),
      ["membership_revoked", "membership_revoked", "membership_revoked"],
    ],
    [
      "revoked agent",
      buildAgent({ status: "revoked" }),
      ["membership_revoked", "membership_revoked", "membership_revoked"],
    ],
    [
      "unknown principal",
      null,
      ["membership_missing", "membership_missing", "membership_missing"],
    ],
  ])(
    "decides read, edit and approve: %s",
    async (_description, membership, decisions) => {
      expect(await decide(membership, client)).toEqual(decisions);
    },
  );

  it("records the client the principal came through", async () => {
    const membership = buildHuman();

    const result = await resolvePrincipal(
      { userId: membership.userId, client },
      buildLookup(membership),
    );

    expect(result).toMatchObject({ ok: true, principal: { client } });
  });
});

describe("agent restrictions", () => {
  it("ignores approval fields supplied on an agent membership", async () => {
    const overrides = {
      isApprover: true,
      administrator: true,
      role: "approver",
      permissions: { read: true, edit: true, approve: true },
    };

    const principal = deriveAgent(overrides);

    expect(principal.role).toBe("agent");
    expect(principal.permissions.approve).toBe(false);
    expect(await decide(buildAgent(overrides), "mcp")).toEqual([
      "allowed",
      "allowed",
      "approval_forbidden",
    ]);
  });

  it("drops duplicate and unallowlisted scopes", () => {
    const principal = deriveAgent({
      scopes: [
        "crm:read",
        "crm:approve",
        "approve",
        "*",
        "crm:admin",
        "CRM:EDIT",
        "crm:read",
      ],
    });

    expect(principal.scopes).toEqual(["crm:read"]);
    expect(principal.permissions).toEqual({
      read: true,
      edit: false,
      approve: false,
    });
  });

  it.each([
    ["a string", "crm:read crm:edit"],
    ["an object", { "crm:read": true }],
    ["undefined", undefined],
  ])("grants nothing when scopes are %s", (_description, scopes) => {
    const principal = deriveAgent({ scopes });

    expect(principal.scopes).toEqual([]);
    expect(principal.permissions).toEqual({
      read: false,
      edit: false,
      approve: false,
    });
  });

  it("ignores roles and scopes claimed by the caller's identity", async () => {
    const membership = buildAgent({ scopes: ["crm:read"] });
    const lookup = buildLookup(membership);
    const identity: VerifiedIdentity = {
      userId: membership.userId,
      client: "mcp",
    };
    const inflatedIdentity = {
      ...identity,
      role: "approver",
      isApprover: true,
      scopes: ["crm:edit", "crm:approve"],
    };

    const result = await resolvePrincipal(inflatedIdentity, lookup);

    expect(result).toEqual(await resolvePrincipal(identity, lookup));
  });
});

describe("untrusted membership data", () => {
  it.each([
    ["belongs to another user", { userId: "SYNTH-USER-0002" }],
    ["has an unrecognized kind", { kind: "service" }],
  ])("denies a record that %s", (_description, overrides) => {
    const result = derivePrincipal(
      { userId: "SYNTH-USER-0001", client: "web" },
      buildHuman(overrides),
    );

    expect(result).toMatchObject({
      ok: false,
      denial: { code: "membership_missing" },
    });
  });

  it("requires a boolean approver designation", async () => {
    expect(await decide(buildHuman({ isApprover: "true" }), "web")).toEqual([
      "allowed",
      "allowed",
      "approval_forbidden",
    ]);
  });

  it("denies an action outside the permission model", () => {
    const resolved = derivePrincipal(
      { userId: "SYNTH-USER-0001", client: "web" },
      buildHuman({ isApprover: true }),
    );

    const result = authorizePrincipal(
      resolved,
      "constructor" as PrincipalAction,
    );

    expect(result).toMatchObject({ ok: false });
  });
});

describe("withAuthorizedAction", () => {
  const writeLog: string[] = [];
  const write = vi.fn(async ({ userId }: { userId: string }) => {
    writeLog.push(userId);
    return "SYNTH-WRITE-0001";
  });

  beforeEach(() => {
    writeLog.length = 0;
    write.mockClear();
  });

  it.each<
    [
      description: string,
      membership: TrustedMembershipRecord,
      action: PrincipalAction,
    ]
  >([
    ["an approver approve", buildHuman({ isApprover: true }), "approve"],
    ["an agent with the edit scope edit", buildAgent(), "edit"],
  ])("lets %s", async (_description, membership, action) => {
    const result = await withAuthorizedAction(
      { userId: membership.userId, client: "web" },
      buildLookup(membership),
      action,
      write,
    );

    expect(result).toEqual({ ok: true, value: "SYNTH-WRITE-0001" });
    expect(writeLog).toEqual([membership.userId]);
  });

  it.each<
    [
      code: string,
      status: number,
      membership: TrustedMembershipRecord | null,
      action: PrincipalAction,
    ]
  >([
    ["membership_missing", 403, null, "edit"],
    ["membership_revoked", 403, buildHuman({ status: "revoked" }), "edit"],
    ["membership_revoked", 403, buildAgent({ status: "revoked" }), "edit"],
    ["scope_denied", 403, buildAgent({ scopes: ["crm:read"] }), "edit"],
    ["approval_forbidden", 403, buildAgent(), "approve"],
  ])(
    "returns %s (%i) without writing",
    async (code, status, membership, action) => {
      const result = await withAuthorizedAction(
        { userId: membership?.userId ?? "SYNTH-UNKNOWN-0001", client: "mcp" },
        buildLookup(...(membership ? [membership] : [])),
        action,
        write,
      );

      expect(result).toMatchObject({ ok: false, denial: { code, status } });
      expect(write).not.toHaveBeenCalled();
      expect(writeLog).toEqual([]);
    },
  );

  it.each<[description: string, identity: unknown]>([
    ["no identity", undefined],
    ["a null identity", null],
    ["an empty user id", { userId: "", client: "web" }],
    ["a blank user id", { userId: "  ", client: "web" }],
    ["a non-string user id", { userId: 1, client: "web" }],
    ["an unknown client", { userId: "SYNTH-USER-0001", client: "cron" }],
  ])(
    "returns unauthenticated for %s without a lookup or a write",
    async (_description, identity) => {
      const lookup = buildLookup(buildHuman({ isApprover: true }));

      const result = await withAuthorizedAction(
        identity as VerifiedIdentity,
        lookup,
        "edit",
        write,
      );

      expect(result).toMatchObject({
        ok: false,
        denial: { code: "unauthenticated", status: 401 },
      });
      expect(lookup).not.toHaveBeenCalled();
      expect(write).not.toHaveBeenCalled();
      expect(writeLog).toEqual([]);
    },
  );

  it.each<[description: string, lookup: MembershipLookup]>([
    ["rejects", () => Promise.reject(new Error(LOOKUP_ERROR_TEXT))],
    [
      "throws",
      () => {
        throw new Error(LOOKUP_ERROR_TEXT);
      },
    ],
  ])(
    "returns a safe membership_lookup_failed when the lookup %s",
    async (_description, lookup) => {
      const result = await withAuthorizedAction(
        { userId: "SYNTH-USER-0001", client: "web" },
        lookup,
        "edit",
        write,
      );

      expect(result).toMatchObject({
        ok: false,
        denial: { code: "membership_lookup_failed", status: 503 },
      });
      expect(JSON.stringify(result)).not.toContain(LOOKUP_ERROR_TEXT);
      expect(write).not.toHaveBeenCalled();
      expect(writeLog).toEqual([]);
    },
  );

  it("propagates a failed write instead of reporting a denial", async () => {
    const membership = buildHuman();

    await expect(
      withAuthorizedAction(
        { userId: membership.userId, client: "web" },
        buildLookup(membership),
        "edit",
        () => Promise.reject(new Error("SYNTH-WRITE-FAILED")),
      ),
    ).rejects.toThrow("SYNTH-WRITE-FAILED");
  });
});

vi.mock("../_vendor/esm/jose.js", () => ({ createRemoteJWKSet: vi.fn() }));

const { findSale, getUserById } = vi.hoisted(() => ({
  findSale: vi.fn(),
  getUserById: vi.fn(),
}));

vi.mock("./supabaseAdmin.ts", () => ({
  supabaseAdmin: {
    from: () => ({
      select: () => ({
        eq: (column: string, id: string) => ({
          maybeSingle: () => findSale(column, id),
        }),
      }),
    }),
    auth: { admin: { getUserById } },
  },
}));

describe.each(CLIENTS)("%s membership boundary", (client) => {
  let auth: typeof Authentication;
  const userId = "SYNTH-USER-0001";
  const sale = { id: 1, user_id: userId, administrator: true, disabled: false };
  const agent = {
    crm_role: "agent",
    crm_agent_id: "SYNTH-AGENT-0001",
    crm_scopes: ["crm:read"],
  };
  const untrusted = {
    crm_role: "approver",
    crm_scopes: ["crm:edit", "crm:approve"],
    client: client === "web" ? "mcp" : "web",
    userId: "SYNTH-OTHER",
  };

  beforeAll(async () => {
    vi.stubGlobal("Deno", { env: { get: () => "http://localhost" } });
    try {
      auth = await import("./authentication.ts");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  const respond = (
    action: PrincipalAction,
    handle: (principal: Principal) => Promise<Response>,
    id = userId,
  ) => {
    const claims = {
      sub: id,
      user_metadata: untrusted,
      app_metadata: untrusted,
      ...untrusted,
    };
    if (client === "mcp")
      return auth.respondForMcpClaims(claims, action, handle);
    const req = new Request("http://localhost", {
      method: "POST",
      body: JSON.stringify(untrusted),
    });
    const user = { id, ...claims };
    return auth.PrincipalMiddleware(action)(req, user, (_, principal) =>
      handle(principal),
    );
  };

  const setAuthUser = (
    app_metadata: Record<string, unknown>,
    overrides: Record<string, unknown> = {},
  ) =>
    getUserById.mockResolvedValue({
      data: {
        user: {
          id: userId,
          app_metadata,
          user_metadata: untrusted,
          ...overrides,
        },
      },
      error: null,
    });

  beforeEach(() => {
    findSale.mockReset().mockResolvedValue({ data: sale, error: null });
    getUserById.mockReset();
    setAuthUser({});
  });

  const handle = async (principal: Principal) => Response.json(principal);

  it.each([
    ["active teammate", sale, {}, ["allowed", "allowed", "approval_forbidden"]],
    [
      "designated approver",
      { ...sale, administrator: false },
      { crm_role: "approver" },
      ["allowed", "allowed", "allowed"],
    ],
    [
      "scoped agent",
      sale,
      agent,
      ["allowed", "scope_denied", "approval_forbidden"],
    ],
    [
      "active teammate with an expired ban",
      sale,
      {},
      ["allowed", "allowed", "approval_forbidden"],
      { banned_until: "2000-01-01T00:00:00Z" },
    ],
    [
      "scoped agent with an expired ban",
      sale,
      agent,
      ["allowed", "scope_denied", "approval_forbidden"],
      { banned_until: "2000-01-01T00:00:00Z" },
    ],
    [
      "revoked member",
      { ...sale, disabled: true },
      { crm_role: "approver" },
      Array(3).fill("membership_revoked"),
    ],
    [
      "unknown principal",
      null,
      { crm_role: "approver" },
      Array(3).fill("membership_missing"),
    ],
    [
      "another user's sale",
      { ...sale, user_id: "SYNTH-OTHER" },
      { crm_role: "approver" },
      Array(3).fill("membership_missing"),
    ],
    [
      "agent without an id",
      sale,
      { ...agent, crm_agent_id: " " },
      Array(3).fill("membership_missing"),
    ],
    [
      "agent marked only by actor type",
      sale,
      { actor_type: "agent" },
      Array(3).fill("membership_missing"),
    ],
    [
      "scoped agent marked by actor type beside an approver role",
      sale,
      { ...agent, crm_role: "approver", actor_type: "agent" },
      ["allowed", "scope_denied", "approval_forbidden"],
    ],
    [
      "teammate marked as a human actor",
      sale,
      { actor_type: "human" },
      ["allowed", "allowed", "approval_forbidden"],
    ],
  ] as const)(
    "checks read, edit and approve for %s",
    async (
      _,
      row,
      metadata,
      decisions,
      authState?: Record<string, unknown>,
    ) => {
      findSale.mockResolvedValue({ data: row, error: null });
      setAuthUser(metadata, authState);
      for (const [i, action] of ACTIONS.entries()) {
        const execute = vi.fn(handle);
        const response = await respond(action, execute);
        if (decisions[i] === "allowed") {
          expect(response.status).toBe(200);
          expect(await response.json()).toMatchObject({ userId, client });
          expect(execute).toHaveBeenCalledOnce();
        } else {
          expect(response.status).toBe(403);
          expect(await response.json()).toMatchObject({ code: decisions[i] });
          expect(execute).not.toHaveBeenCalled();
        }
      }
      expect(findSale).toHaveBeenCalledWith("user_id", userId);
      expect(getUserById).toHaveBeenCalledWith(userId);
    },
  );

  it.each([
    [
      "banned approver",
      { crm_role: "approver" },
      { banned_until: "2099-01-01T00:00:00Z" },
    ],
    ["banned agent", agent, { banned_until: "2099-01-01T00:00:00Z" }],
    [
      "deleted approver",
      { crm_role: "approver" },
      { deleted_at: "2026-12-01T00:00:00Z" },
    ],
    ...[
      "not-a-date",
      "",
      "none",
      "banned 1",
      "2000-13-45T00:00:00Z",
      "2021-02-29T01:02:03Z",
      "2025-02-29T12:00:00Z",
      "2000-02-30T00:00:00Z",
      "2024-04-31T00:00:00.5+02:00",
      "2024-01-01T24:00:00Z",
      "2024-01-01T00:00:00+24:00",
      12345,
      {},
    ].map(
      (banned_until) =>
        [
          `approver with malformed banned_until ${JSON.stringify(banned_until)}`,
          { crm_role: "approver" },
          { banned_until },
        ] as const,
    ),
  ] as const)(
    "revokes read, edit and approve while the sale is enabled: %s",
    async (_, metadata, authState) => {
      setAuthUser(metadata, authState);
      for (const action of ACTIONS) {
        const execute = vi.fn(handle);
        const response = await respond(action, execute);
        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({
          code: "membership_revoked",
        });
        expect(execute).not.toHaveBeenCalled();
      }
    },
  );

  it.each(
    [true, null, undefined, "false", 0].flatMap((disabled) => [
      [disabled, "no ban", {}] as const,
      [
        disabled,
        "an expired ban",
        { banned_until: "2000-01-01T00:00:00Z" },
      ] as const,
    ]),
  )(
    "revokes read, edit and approve when sales.disabled is %j with %s",
    async (disabled, _, authState) => {
      findSale.mockResolvedValue({ data: { ...sale, disabled }, error: null });
      setAuthUser({ crm_role: "approver" }, authState);
      for (const action of ACTIONS) {
        const execute = vi.fn(handle);
        const response = await respond(action, execute);
        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({
          code: "membership_revoked",
        });
        expect(execute).not.toHaveBeenCalled();
      }
    },
  );

  it.each([
    ["the ban and deletion are null", { banned_until: null, deleted_at: null }],
    ["the ban has expired", { banned_until: "2000-01-01T00:00:00Z" }],
    [
      "the expired ban has microseconds",
      { banned_until: "2000-01-01T00:00:00.123456Z" },
    ],
    [
      "the expired ban fell on a leap day in another offset",
      { banned_until: "2024-02-29T23:59:59-05:00" },
    ],
  ])("keeps granted permissions when %s", async (_, authState) => {
    setAuthUser({ crm_role: "approver" }, authState);
    const execute = vi.fn(handle);

    const response = await respond("approve", execute);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      permissions: { read: true, edit: true, approve: true },
    });
    expect(execute).toHaveBeenCalledOnce();
  });

  it.each([
    ["2030-01-01T00:00:00Z", 0, 403],
    ["2030-01-01T00:00:00Z", 1, 200],
    ["2030-01-01T00:00:00.000500Z", 0, 403],
    ["2030-01-01T00:00:00.000500Z", 1, 200],
    ["2030-01-01T02:00:00.000500+02:00", 0, 403],
    ["2030-01-01T02:00:00.000500+02:00", 1, 200],
    ["2030-01-01T00:00:00.001000Z", 0, 403],
  ])(
    "ends a ban until %s only once it is strictly past: %i ms after 2030 gives %i",
    async (banned_until, elapsedMs, status) => {
      setAuthUser({ crm_role: "approver" }, { banned_until });
      const now = vi
        .spyOn(Date, "now")
        .mockReturnValue(Date.UTC(2030, 0, 1) + elapsedMs);
      const execute = vi.fn(handle);

      const response = await respond("approve", execute).finally(() =>
        now.mockRestore(),
      );

      expect(response.status).toBe(status);
      expect(await response.json()).toMatchObject(
        status === 200
          ? { permissions: { approve: true } }
          : { code: "membership_revoked" },
      );
      expect(execute).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
    },
  );

  it("limits agent scopes and refuses claimed approval even after a role change", async () => {
    setAuthUser({ crm_role: "approver" });
    expect((await respond("approve", handle)).status).toBe(200);
    setAuthUser({
      ...agent,
      crm_scopes: ["crm:read", "crm:edit", "crm:approve", "admin"],
      isApprover: true,
      administrator: true,
    });
    const approve = vi.fn(handle);
    const denial = await respond("approve", approve);
    expect(denial.status).toBe(403);
    expect(await denial.json()).toMatchObject({ code: "approval_forbidden" });
    expect(approve).not.toHaveBeenCalled();

    const read = await respond("read", handle);
    expect(await read.json()).toMatchObject({
      kind: "agent",
      agentId: agent.crm_agent_id,
      scopes: ["crm:read", "crm:edit"],
      permissions: { read: true, edit: true, approve: false },
    });
  });

  it.each(["missing", "mismatched"])(
    "denies a sale with a %s Auth user",
    async (state) => {
      if (state === "missing") {
        getUserById.mockResolvedValue({
          data: { user: null },
          error: { code: "user_not_found" },
        });
      } else {
        setAuthUser({ crm_role: "approver" }, { id: "SYNTH-OTHER" });
      }
      const write = vi.fn(handle);
      const response = await respond("edit", write);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        code: "membership_missing",
      });
      expect(write).not.toHaveBeenCalled();
    },
  );

  it("leaves missing membership unchanged on edit", async () => {
    const writes: (typeof sale)[] = [];
    findSale.mockImplementation(async (_, id) => ({
      data: writes.find((row) => row.user_id === id) ?? null,
      error: null,
    }));
    const write = vi.fn(async () => {
      writes.push(sale);
      return new Response();
    });
    const response = await respond("edit", write);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "membership_missing" });
    expect(write).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
    expect((await findSale("user_id", userId)).data).toBeNull();
  });

  it("denies an empty subject before lookup", async () => {
    const response = await respond("edit", handle, "");
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ code: "unauthenticated" });
    expect(findSale).not.toHaveBeenCalled();
    expect(getUserById).not.toHaveBeenCalled();
  });

  it.each(["sales", "auth", "rejection"])(
    "fails closed on %s lookup failure",
    async (source) => {
      const error = new Error(LOOKUP_ERROR_TEXT);
      if (source === "sales") findSale.mockResolvedValue({ data: null, error });
      if (source === "auth")
        getUserById.mockResolvedValue({ data: { user: null }, error });
      if (source === "rejection") getUserById.mockRejectedValue(error);
      const write = vi.fn(handle);
      const response = await respond("edit", write);
      expect(response.status).toBe(503);
      const body = await response.json();
      expect(body.code).toBe("membership_lookup_failed");
      expect(JSON.stringify(body)).not.toContain(LOOKUP_ERROR_TEXT);
      expect(write).not.toHaveBeenCalled();
    },
  );
});
