import { HttpError } from "ra-core";

import { getSalesErrorNotification } from "../../sales/salesErrorNotification";
import { getSupabaseClient } from "./supabase";

const MEMBER_STATUSES = ["invited", "active", "revoked"] as const;

export type WorkspaceMemberStatus = (typeof MEMBER_STATUSES)[number];

export type WorkspaceMember = {
  saleId: number;
  firstName: string;
  lastName: string;
  email: string;
  administrator: boolean;
  isApprover: boolean;
  status: WorkspaceMemberStatus;
};

const ACCESS_ERROR_CODES = [
  "human_required",
  "invite_domain_not_allowed",
  "invalid_input",
  "config_invalid",
];

const isWorkspaceMember = (value: unknown): value is WorkspaceMember => {
  const member = (value ?? {}) as Partial<WorkspaceMember>;
  return (
    typeof member.saleId === "number" &&
    typeof member.firstName === "string" &&
    typeof member.lastName === "string" &&
    typeof member.email === "string" &&
    typeof member.administrator === "boolean" &&
    typeof member.isApprover === "boolean" &&
    MEMBER_STATUSES.some((status) => status === member.status)
  );
};

const parseWorkspaceRoster = (payload: unknown): WorkspaceMember[] => {
  const members = (payload as { data?: { members?: unknown } } | null)?.data
    ?.members;
  if (!Array.isArray(members) || !members.every(isWorkspaceMember)) {
    throw new Error("The workspace roster could not be read");
  }
  return members;
};

export const fetchWorkspaceRoster = async (): Promise<WorkspaceMember[]> => {
  const { data, error } = await getSupabaseClient().functions.invoke("users", {
    method: "GET",
  });
  if (error?.context instanceof Response) {
    const { status } = error.context;
    const body = await error.context.json().catch(() => null);
    throw new HttpError(body?.message ?? error.message, status, body);
  }
  if (error) throw error;
  return parseWorkspaceRoster(data);
};

export const formatWorkspaceAccessError = (
  error: unknown,
  fallbackMessage: string,
) => {
  const code =
    error instanceof HttpError
      ? error.body?.code
      : (error as { code?: string }).code;
  return ACCESS_ERROR_CODES.includes(code)
    ? { message: `crm.settings.access.errors.${code}`, args: {} }
    : getSalesErrorNotification(error, fallbackMessage);
};
