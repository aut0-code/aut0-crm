import {
  AuthSessionMissingError,
  createClient,
  isAuthApiError,
  isAuthError,
  isAuthSessionMissingError,
} from "@supabase/supabase-js";

import { config } from "../root/config";
import type { Sale } from "../types";

const PENDING_LINK_KEY = "aut0.crm.pending_invitation";

type LinkType = "invite" | "recovery";

export type GoogleReturn =
  | { result: "code"; code: string }
  | { result: "refused" | "cancelled" | "failed" };

interface PendingLink {
  /** Absent once the link is dead: only its type is still worth knowing. */
  tokens?: { accessToken: string; refreshToken: string };
  type: LinkType;
  google?: "started" | GoogleReturn;
}

export type Invitee = Pick<
  Sale,
  "first_name" | "last_name" | "email" | "avatar"
>;

export type LinkContent =
  | { status: "expired"; type: LinkType }
  | { status: "recovery" }
  | { status: "invite"; invitee: Invitee; userId: string };

export const clearPendingLink = (): void =>
  sessionStorage.removeItem(PENDING_LINK_KEY);

export const savePendingLink = (link: PendingLink): void =>
  sessionStorage.setItem(PENDING_LINK_KEY, JSON.stringify(link));

export const readPendingLink = (): PendingLink => {
  const saved = sessionStorage.getItem(PENDING_LINK_KEY);
  return saved == null ? { type: "invite" } : JSON.parse(saved);
};

export const replacePendingLink = (search: string): void => {
  const params = new URLSearchParams(search);
  const accessToken = params.get("access_token");
  const refreshToken = params.get("refresh_token");
  if (!accessToken || !refreshToken) {
    if (params.get("type") === "recovery") {
      savePendingLink({ type: "recovery" });
    } else {
      clearPendingLink();
    }
    return;
  }
  savePendingLink({
    tokens: { accessToken, refreshToken },
    type: params.get("type") === "invite" ? "invite" : "recovery",
  });
};

export const forgetTokens = (): void =>
  savePendingLink({ type: readPendingLink().type });

const DEAD_SESSION_CODES = [
  "invalid_jwt",
  "refresh_token_already_used",
  "refresh_token_not_found",
  "session_expired",
  "user_banned",
];

export const isRejectedLink = (error: unknown): boolean =>
  isAuthSessionMissingError(error) ||
  (isAuthError(error) && DEAD_SESSION_CODES.includes(String(error.code))) ||
  (isAuthApiError(error) && (error.status === 401 || error.status === 403));

/**
 * Checks the tokens like a save does, refreshing an expired access token. The
 * shared client would sign the person in before they choose a password.
 */
const openSession = async ({
  accessToken,
  refreshToken,
}: NonNullable<PendingLink["tokens"]>) => {
  const client = createClient(
    config.supabaseUrl!,
    config.supabasePublishableKey!,
    {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
        storageKey: PENDING_LINK_KEY,
      },
    },
  );
  const { data, error } = await client.auth.setSession({
    access_token: accessToken,
    refresh_token: refreshToken,
  });
  if (error) throw error;
  if (!data.session) throw new AuthSessionMissingError();
  return data.session;
};

const readInvitedSale = async (accessToken: string, userId: string) => {
  const client = createClient(
    config.supabaseUrl!,
    config.supabasePublishableKey!,
    { accessToken: async () => accessToken },
  );
  const { data, error } = await client
    .from("sales")
    .select("first_name, last_name, avatar, disabled")
    .eq("user_id", userId)
    .maybeSingle<
      Pick<Sale, "first_name" | "last_name" | "avatar" | "disabled">
    >();
  if (error) throw error;
  return data;
};

export const loadLink = async (): Promise<LinkContent> => {
  const { type, tokens } = readPendingLink();
  if (!tokens) return { status: "expired", type };

  try {
    const session = await openSession(tokens);
    // A refresh uses up the old tokens. Another link may have replaced them.
    const pendingLink = readPendingLink();
    if (pendingLink.tokens?.refreshToken === tokens.refreshToken) {
      savePendingLink({
        ...pendingLink,
        tokens: {
          accessToken: session.access_token,
          refreshToken: session.refresh_token,
        },
      });
    }
    if (type === "recovery") return { status: "recovery" };

    const { user } = session;
    const sale = await readInvitedSale(session.access_token, user.id);
    if (sale == null || sale.disabled) return { status: "expired", type };

    const { first_name, last_name, avatar } = sale;
    return {
      status: "invite",
      userId: user.id,
      invitee: { first_name, last_name, avatar, email: user.email ?? "" },
    };
  } catch (error: unknown) {
    if (isRejectedLink(error)) return { status: "expired", type };
    throw error;
  }
};

export const isOutsideGoogleDomain = (email: string): boolean => {
  const domain = config.googleSignInDomain?.toLowerCase();
  return (
    domain != null &&
    email.slice(email.lastIndexOf("@") + 1).toLowerCase() !== domain
  );
};

export const getPasswordRefusal = (error: unknown): string | undefined =>
  isAuthError(error) && error.status === 422 ? error.message : undefined;
