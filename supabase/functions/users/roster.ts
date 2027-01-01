import {
  isAuthAccessRevoked,
  type AuthUser,
  type Principal,
} from "../_shared/principal.ts";

export type VisibleSale = {
  id: number;
  user_id: string;
  first_name: string;
  last_name: string;
  email: string;
  administrator: boolean;
  disabled: boolean;
};

export type RosterAuthUser = Omit<AuthUser, "app_metadata"> & {
  app_metadata: AuthUser["app_metadata"] | null;
  last_sign_in_at?: string | null;
};

type WorkspaceMember = {
  saleId: number;
  firstName: string;
  lastName: string;
  email: string;
  administrator: boolean;
  isApprover: boolean;
  status: "invited" | "active" | "revoked";
};

export type RosterDeps = {
  listSalesReadableByCaller: () => Promise<VisibleSale[]>;
  loadAuthUser: (userId: string) => Promise<RosterAuthUser | null>;
};

export class HumanRequiredError extends Error {
  readonly code = "human_required";
  readonly status = 403;

  constructor() {
    super("Only people can manage or view workspace members");
  }
}

export const isAgentAccount = (
  metadata: Record<string, unknown> | null | undefined,
): boolean =>
  metadata?.crm_role === "agent" || metadata?.actor_type === "agent";

const toStatus = (
  sale: VisibleSale,
  authUser: RosterAuthUser | null,
): WorkspaceMember["status"] => {
  if (sale.disabled || !authUser || isAuthAccessRevoked(authUser)) {
    return "revoked";
  }
  return authUser.last_sign_in_at ? "active" : "invited";
};

export const loadWorkspaceRoster = async (
  principal: Principal,
  { listSalesReadableByCaller, loadAuthUser }: RosterDeps,
): Promise<WorkspaceMember[]> => {
  if (principal.kind !== "human") throw new HumanRequiredError();

  const accounts = await Promise.all(
    (await listSalesReadableByCaller()).map(async (sale) => ({
      sale,
      authUser: await loadAuthUser(sale.user_id),
    })),
  );
  return accounts
    .filter(({ authUser }) => !isAgentAccount(authUser?.app_metadata))
    .map(({ sale, authUser }) => ({
      saleId: sale.id,
      firstName: sale.first_name,
      lastName: sale.last_name,
      email: sale.email,
      administrator: sale.administrator,
      isApprover: authUser?.app_metadata?.crm_role === "approver",
      status: toStatus(sale, authUser),
    }));
};
