import type { FunctionInvokeOptions } from "@supabase/supabase-js";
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

export const invokeFunction = async (
  name: string,
  options: FunctionInvokeOptions,
): Promise<unknown> => {
  const { data, error } = await getSupabaseClient().functions.invoke(
    name,
    options,
  );
  if (error?.context instanceof Response) {
    const { status } = error.context;
    const body = await error.context.json().catch(() => null);
    throw new HttpError(body?.message ?? error.message, status, body);
  }
  if (error) throw error;
  return data;
};

export const fetchWorkspaceRoster = async (): Promise<WorkspaceMember[]> =>
  parseWorkspaceRoster(await invokeFunction("users", { method: "GET" }));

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

export const GOOGLE_CAPABILITY_SCOPES = {
  read_mail: "https://www.googleapis.com/auth/gmail.readonly",
  read_calendar: "https://www.googleapis.com/auth/calendar.readonly",
  send_mail: "https://www.googleapis.com/auth/gmail.send",
  write_calendar: "https://www.googleapis.com/auth/calendar.events",
  files: "https://www.googleapis.com/auth/drive.file",
} as const;

export type GoogleCapability = keyof typeof GOOGLE_CAPABILITY_SCOPES;

const CONNECTION_STATUSES = [
  "not_connected",
  "connected",
  "reconnect_needed",
  "disconnected",
] as const;
const RECONNECT_REASONS = [
  "provider_revoked",
  "credential_missing",
  "scopes_changed",
] as const;
const SYNC_SOURCES = ["gmail", "calendar"] as const;
const SYNC_STATUSES = [
  "idle",
  "running",
  "backoff",
  "resync_required",
  "reconnect_required",
] as const;
const SYNC_ERROR_CODES = [
  "cursor_expired",
  "rate_limited",
  "provider_unavailable",
  "processing_failed",
  "access_revoked",
  "disconnected",
] as const;

export type GoogleConnectionStatus = (typeof CONNECTION_STATUSES)[number];
export type GoogleSyncSource = (typeof SYNC_SOURCES)[number];

export type GoogleSyncState = {
  source: GoogleSyncSource;
  status: (typeof SYNC_STATUSES)[number] | "not_synced";
  lastSyncedAt: string | null;
  lastErrorCode: (typeof SYNC_ERROR_CODES)[number] | null;
};

type GoogleConnectionSummary = {
  accountId: string;
  accountEmail: string;
  status: GoogleConnectionStatus;
  scopes: string[];
  connectedAt: string | null;
  disconnectedAt: string | null;
  reconnectReason: (typeof RECONNECT_REASONS)[number] | null;
  isDesignated: boolean;
  isOwn: boolean;
  ownerName: string | null;
};

export type GoogleConnection = GoogleConnectionSummary & {
  sync: GoogleSyncState[];
};

export type GoogleConsentReturn =
  | { kind: "code"; code: string; state: string }
  | { kind: "error"; error: string; state: string };

type SyncCursorRow = {
  account_id: string;
  source: GoogleSyncSource;
  status: (typeof SYNC_STATUSES)[number];
  last_synced_at: string | null;
  last_error_code: (typeof SYNC_ERROR_CODES)[number] | null;
};

const GOOGLE_FUNCTION = "google-connect";
const CONSENT_PARAMS = [
  "code",
  "state",
  "error",
  "error_description",
  "scope",
  "authuser",
  "hd",
  "prompt",
  "iss",
];

const GOOGLE_ERROR_KEYS = new Map([
  ["access_denied", "access_denied"],
  ["approval_forbidden", "approval_forbidden"],
  ["human_required", "human_required"],
  ["config_invalid", "config_invalid"],
  ["redirect_uri_not_allowed", "config_invalid"],
  ["account_not_designated", "account_not_designated"],
  ["invalid_state", "consent_expired"],
  ["state_expired", "consent_expired"],
  ["state_replayed", "consent_expired"],
  ["state_actor_mismatch", "state_actor_mismatch"],
  ["unverified_identity", "account_mismatch"],
  ["account_mismatch", "account_mismatch"],
  ["account_binding_conflict", "account_conflict"],
  ["subject_already_bound", "account_conflict"],
  ["scope_excessive", "scopes_unexpected"],
  ["scope_insufficient", "scopes_unexpected"],
  ["connection_missing", "connection_missing"],
  ["provider_error", "provider_error"],
  ["capability_missing", "capability_missing"],
  ["offline_access_missing", "offline_access_missing"],
  ["account_owned_elsewhere", "account_owned_elsewhere"],
]);

const isOneOf = <T extends string>(
  values: readonly T[],
  value: unknown,
): value is T => values.some((candidate) => candidate === value);

const isTextOrNull = (value: unknown): value is string | null =>
  value === null || typeof value === "string";

const isConnectionSummary = (
  value: unknown,
): value is GoogleConnectionSummary => {
  const connection = (value ?? {}) as Partial<GoogleConnectionSummary>;
  return (
    typeof connection.accountId === "string" &&
    typeof connection.accountEmail === "string" &&
    isOneOf(CONNECTION_STATUSES, connection.status) &&
    Array.isArray(connection.scopes) &&
    connection.scopes.every((scope) => typeof scope === "string") &&
    isTextOrNull(connection.connectedAt) &&
    isTextOrNull(connection.disconnectedAt) &&
    (connection.reconnectReason === null ||
      isOneOf(RECONNECT_REASONS, connection.reconnectReason)) &&
    typeof connection.isDesignated === "boolean" &&
    typeof connection.isOwn === "boolean" &&
    isTextOrNull(connection.ownerName)
  );
};

const pickSummaryFields = ({
  accountId,
  accountEmail,
  status,
  scopes,
  connectedAt,
  disconnectedAt,
  reconnectReason,
  isDesignated,
  isOwn,
  ownerName,
}: GoogleConnectionSummary): GoogleConnectionSummary => ({
  accountId,
  accountEmail,
  status,
  scopes,
  connectedAt,
  disconnectedAt,
  reconnectReason,
  isDesignated,
  isOwn,
  ownerName,
});

const parseGoogleConnections = (
  payload: unknown,
): GoogleConnectionSummary[] => {
  const connections = (payload as { data?: { connections?: unknown } } | null)
    ?.data?.connections;
  if (!Array.isArray(connections) || !connections.every(isConnectionSummary)) {
    throw new Error("The Google connections could not be read");
  }
  return connections.map(pickSummaryFields);
};

const isSyncCursorRow = (value: unknown): value is SyncCursorRow => {
  const row = (value ?? {}) as Partial<SyncCursorRow>;
  return (
    typeof row.account_id === "string" &&
    isOneOf(SYNC_SOURCES, row.source) &&
    isOneOf(SYNC_STATUSES, row.status) &&
    isTextOrNull(row.last_synced_at) &&
    (row.last_error_code === null ||
      isOneOf(SYNC_ERROR_CODES, row.last_error_code))
  );
};

const fetchSyncCursors = async (
  accountIds: string[],
): Promise<SyncCursorRow[]> => {
  const { data, error, status } = await getSupabaseClient()
    .from("crm_google_sync_cursors")
    .select("account_id, source, status, last_synced_at, last_error_code")
    .in("account_id", accountIds);
  if (error) throw new HttpError(error.message, status, error);
  if (!data.every(isSyncCursorRow)) {
    throw new Error("The Google sync state could not be read");
  }
  return data;
};

const getSyncState = (
  accountId: string,
  source: GoogleSyncSource,
  cursors: SyncCursorRow[],
): GoogleSyncState => {
  const cursor = cursors.find(
    (row) => row.account_id === accountId && row.source === source,
  );
  return {
    source,
    status: cursor?.status ?? "not_synced",
    lastSyncedAt: cursor?.last_synced_at ?? null,
    lastErrorCode: cursor?.last_error_code ?? null,
  };
};

const fetchConnectionsWhere = async (
  isIncluded: (connection: GoogleConnectionSummary) => boolean,
): Promise<GoogleConnection[]> => {
  const connections = parseGoogleConnections(
    await invokeFunction(GOOGLE_FUNCTION, { method: "GET" }),
  ).filter(isIncluded);
  if (connections.length === 0) return [];
  const cursors = await fetchSyncCursors(
    connections.map(({ accountId }) => accountId),
  );
  return connections.map((connection) => ({
    ...connection,
    sync: SYNC_SOURCES.map((source) =>
      getSyncState(connection.accountId, source, cursors),
    ),
  }));
};

export const fetchGoogleConnections = (): Promise<GoogleConnection[]> =>
  fetchConnectionsWhere(({ isDesignated }) => isDesignated);

export const fetchOwnGoogleConnections = (): Promise<GoogleConnection[]> =>
  fetchConnectionsWhere(({ isOwn }) => isOwn);

const isWebUrl = (value: unknown): value is string =>
  typeof value === "string" &&
  URL.canParse(value) &&
  ["http:", "https:"].includes(new URL(value).protocol);

export const startGoogleConnection = async (
  accountEmail: string,
  redirectUri: string,
  capabilities?: readonly GoogleCapability[],
): Promise<{ authorizationUrl: string; state: string }> => {
  const reply = (await invokeFunction(GOOGLE_FUNCTION, {
    body: { action: "start", accountEmail, redirectUri, capabilities },
  })) as { data?: { authorizationUrl?: unknown } } | null;
  const authorizationUrl = reply?.data?.authorizationUrl;
  const state =
    isWebUrl(authorizationUrl) &&
    new URL(authorizationUrl).searchParams.get("state");
  if (!state) {
    throw new Error("The Google consent page could not be opened");
  }
  return { authorizationUrl, state };
};

export const completeGoogleConnection = async ({
  state,
  code,
}: {
  state: string;
  code: string;
}): Promise<string> => {
  const reply = (await invokeFunction(GOOGLE_FUNCTION, {
    body: { action: "callback", state, code },
  })) as { data?: { connection?: { accountEmail?: unknown } } } | null;
  const accountEmail = reply?.data?.connection?.accountEmail;
  if (typeof accountEmail !== "string") {
    throw new Error("The Google connection could not be read");
  }
  return accountEmail;
};

export const disconnectGoogleConnection = async (
  accountEmail: string,
): Promise<{ isRevocationUnconfirmed: boolean }> => {
  const reply = (await invokeFunction(GOOGLE_FUNCTION, {
    body: { action: "disconnect", accountEmail },
  })) as { data?: { providerRevocation?: unknown } } | null;
  return {
    isRevocationUnconfirmed: reply?.data?.providerRevocation === "unconfirmed",
  };
};

export const fetchOwnGoogleAddress = async (): Promise<string> => {
  const { data, error } = await getSupabaseClient().auth.getUser();
  if (error) throw error;
  if (!data.user.email) throw new Error("The account has no email address");
  return data.user.email.toLowerCase();
};

/** Asks the server, because the stored session keeps the role from sign-in. */
export const fetchIsApprover = async (): Promise<boolean> => {
  const { data, error } = await getSupabaseClient().auth.getUser();
  if (error) throw error;
  const { actor_type, crm_role } = data.user.app_metadata;
  return crm_role === "approver" && actor_type !== "agent";
};

export const parseGoogleConsentReturn = (
  search: string,
): GoogleConsentReturn | null => {
  const params = new URLSearchParams(search);
  const state = params.get("state");
  const code = params.get("code");
  const error = params.get("error");
  if (!state) return null;
  if (error) return { kind: "error", error, state };
  return code ? { kind: "code", code, state } : null;
};

export const stripGoogleConsentParams = ({
  pathname,
  search,
  hash,
}: Pick<Location, "pathname" | "search" | "hash">): string => {
  const params = new URLSearchParams(search);
  CONSENT_PARAMS.forEach((name) => params.delete(name));
  const rest = params.toString();
  return `${pathname}${rest ? `?${rest}` : ""}${hash}`;
};

export const formatGoogleConnectError = (
  error: unknown,
  fallbackMessage: string,
): string => {
  const key =
    error instanceof HttpError && GOOGLE_ERROR_KEYS.get(error.body?.code);
  return key ? `crm.settings.google.errors.${key}` : fallbackMessage;
};
