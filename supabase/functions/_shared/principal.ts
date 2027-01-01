import { createErrorResponse } from "./utils.ts";

const CLIENT_CHANNELS = ["web", "mcp"] as const;
const AGENT_SCOPES = ["crm:read", "crm:edit"] as const;

export type ClientChannel = (typeof CLIENT_CHANNELS)[number];
export type AgentScope = (typeof AGENT_SCOPES)[number];
export type PrincipalAction = "read" | "edit" | "approve";

export type VerifiedIdentity = { userId: string; client: ClientChannel };

type MembershipStatus = "active" | "revoked";

export type TrustedMembershipRecord =
  | {
      kind: "human";
      userId: string;
      saleId: number;
      status: MembershipStatus;
      isApprover: boolean;
      administrator: boolean;
    }
  | {
      kind: "agent";
      userId: string;
      agentId: string;
      status: MembershipStatus;
      scopes: readonly string[];
    };

export type MembershipLookup = (
  userId: string,
) => Promise<TrustedMembershipRecord | null>;

type SaleMembership = {
  id: number;
  user_id: string;
  administrator: boolean;
  disabled: boolean;
};

export type AuthUser = {
  app_metadata: Record<string, unknown>;
  banned_until?: unknown;
  deleted_at?: unknown;
};

const RFC3339_TIMESTAMP =
  /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

// Date.parse rolls dates such as Feb 30 or hour 24 forward instead of rejecting them.
const isRealDateTime = (dateTime: string): boolean => {
  const time = Date.parse(`${dateTime}Z`);
  return (
    !Number.isNaN(time) && new Date(time).toISOString().startsWith(dateTime)
  );
};

// Date.parse drops submillisecond digits, so a tie may still be in the future.
const isPastTimestamp = (value: unknown): boolean => {
  if (typeof value !== "string") return false;
  const dateTime = RFC3339_TIMESTAMP.exec(value)?.[1];
  return (
    dateTime !== undefined &&
    isRealDateTime(dateTime) &&
    Date.parse(value) < Date.now()
  );
};

export const isAuthAccessRevoked = ({
  banned_until,
  deleted_at,
}: Pick<AuthUser, "banned_until" | "deleted_at">) =>
  deleted_at != null ||
  (banned_until != null && !isPastTimestamp(banned_until));

export const isAgentAccount = (
  metadata: Record<string, unknown> | null | undefined,
): boolean =>
  metadata?.crm_role === "agent" || metadata?.actor_type === "agent";

const membershipFromTrustedSources = (
  userId: string,
  sale: SaleMembership | null,
  authUser: AuthUser | null,
): TrustedMembershipRecord | null => {
  if (sale?.user_id !== userId || !authUser?.app_metadata) return null;
  const metadata = authUser.app_metadata;
  const status =
    sale.disabled === false && !isAuthAccessRevoked(authUser)
      ? "active"
      : "revoked";
  if (isAgentAccount(metadata)) {
    const agentId = metadata.crm_agent_id;
    if (typeof agentId !== "string" || !agentId.trim()) return null;
    return {
      kind: "agent",
      userId,
      status,
      agentId,
      scopes: Array.isArray(metadata.crm_scopes) ? metadata.crm_scopes : [],
    };
  }
  return {
    kind: "human",
    userId,
    status,
    saleId: sale.id,
    administrator: sale.administrator,
    isApprover: metadata.crm_role === "approver",
  };
};

export const createMembershipLookup =
  (sources: {
    findSale: (userId: string) => Promise<SaleMembership | null>;
    findAuthUser: (userId: string) => Promise<AuthUser | null>;
  }): MembershipLookup =>
  async (userId) => {
    const [sale, authUser] = await Promise.all([
      sources.findSale(userId),
      sources.findAuthUser(userId),
    ]);
    return membershipFromTrustedSources(userId, sale, authUser);
  };

export type HumanPrincipal = {
  kind: "human";
  userId: string;
  client: ClientChannel;
  saleId: number;
  administrator: boolean;
  role: "teammate" | "approver";
  permissions: { read: true; edit: true; approve: boolean };
};

export type AgentPrincipal = {
  kind: "agent";
  userId: string;
  client: ClientChannel;
  agentId: string;
  role: "agent";
  scopes: readonly AgentScope[];
  permissions: { read: boolean; edit: boolean; approve: false };
};

export type Principal = HumanPrincipal | AgentPrincipal;

const DENIALS = {
  unauthenticated: { status: 401, message: "Authentication required" },
  membership_missing: { status: 403, message: "No active membership" },
  membership_revoked: { status: 403, message: "Membership revoked" },
  membership_lookup_failed: {
    status: 503,
    message: "Membership could not be verified",
  },
  scope_denied: { status: 403, message: "Action not permitted" },
  approval_forbidden: {
    status: 403,
    message: "Approval requires a designated human approver",
  },
} as const;

export type DenialCode = keyof typeof DENIALS;

export type PrincipalDenial = {
  code: DenialCode;
  status: 401 | 403 | 503;
  message: string;
};

type Denied = { ok: false; denial: PrincipalDenial };

export type PrincipalResult = { ok: true; principal: Principal } | Denied;

export type AuthorizedActionResult<T> = { ok: true; value: T } | Denied;

const deny = (code: DenialCode): Denied => ({
  ok: false,
  denial: { code, ...DENIALS[code] },
});

const isVerifiedIdentity = (
  identity: VerifiedIdentity | null | undefined,
): identity is VerifiedIdentity =>
  typeof identity?.userId === "string" &&
  identity.userId.trim() !== "" &&
  CLIENT_CHANNELS.includes(identity.client);

const normalizeAgentScopes = (raw: unknown): AgentScope[] =>
  Array.isArray(raw) ? AGENT_SCOPES.filter((scope) => raw.includes(scope)) : [];

export const derivePrincipal = (
  identity: VerifiedIdentity | null | undefined,
  membership: TrustedMembershipRecord | null,
): PrincipalResult => {
  if (!isVerifiedIdentity(identity)) return deny("unauthenticated");
  const { userId, client } = identity;
  if (membership?.userId !== userId) return deny("membership_missing");
  if (membership.status !== "active") return deny("membership_revoked");

  switch (membership.kind) {
    case "agent": {
      const scopes = normalizeAgentScopes(membership.scopes);
      return {
        ok: true,
        principal: {
          kind: "agent",
          userId,
          client,
          agentId: membership.agentId,
          role: "agent",
          scopes,
          permissions: {
            read: scopes.includes("crm:read"),
            edit: scopes.includes("crm:edit"),
            approve: false,
          },
        },
      };
    }
    case "human": {
      const isApprover = membership.isApprover === true;
      return {
        ok: true,
        principal: {
          kind: "human",
          userId,
          client,
          saleId: membership.saleId,
          administrator: membership.administrator === true,
          role: isApprover ? "approver" : "teammate",
          permissions: { read: true, edit: true, approve: isApprover },
        },
      };
    }
    default:
      return deny("membership_missing");
  }
};

export const authorizePrincipal = (
  result: PrincipalResult,
  action: PrincipalAction,
): PrincipalResult => {
  if (!result.ok || result.principal.permissions[action] === true) {
    return result;
  }
  return deny(action === "approve" ? "approval_forbidden" : "scope_denied");
};

export const resolvePrincipal = async (
  identity: VerifiedIdentity | null | undefined,
  lookup: MembershipLookup,
): Promise<PrincipalResult> => {
  if (!isVerifiedIdentity(identity)) return deny("unauthenticated");
  try {
    return derivePrincipal(identity, await lookup(identity.userId));
  } catch {
    return deny("membership_lookup_failed");
  }
};

export const withAuthorizedAction = async <T>(
  identity: VerifiedIdentity | null | undefined,
  lookup: MembershipLookup,
  action: PrincipalAction,
  execute: (principal: Principal) => Promise<T>,
): Promise<AuthorizedActionResult<T>> => {
  const result = authorizePrincipal(
    await resolvePrincipal(identity, lookup),
    action,
  );
  return result.ok
    ? { ok: true, value: await execute(result.principal) }
    : result;
};

export const respondWithPrincipal = async (
  identity: VerifiedIdentity | null,
  lookup: MembershipLookup,
  action: PrincipalAction,
  handle: (principal: Principal) => Promise<Response>,
): Promise<Response> => {
  const result = await withAuthorizedAction(identity, lookup, action, handle);
  if (result.ok) return result.value;
  const { status, message, code } = result.denial;
  return createErrorResponse(status, message, { code });
};
