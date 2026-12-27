import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  authorizePrincipal,
  derivePrincipal,
  resolvePrincipal,
  withAuthorizedAction,
  type ClientChannel,
  type MembershipLookup,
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
