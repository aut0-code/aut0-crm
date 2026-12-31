import {
  createClient,
  isAuthApiError,
  isAuthError,
  isAuthSessionMissingError,
} from "@supabase/supabase-js";

import { config } from "../root/config";
import type { Sale } from "../types";

const PENDING_LINK_KEY = "aut0.crm.pending_invitation";

export interface PendingLink {
  accessToken: string;
  refreshToken: string;
  type: "invite" | "recovery";
}

export type Invitee = Pick<
  Sale,
  "first_name" | "last_name" | "email" | "avatar"
>;

export type LinkContent =
  | { status: "expired" }
  | { status: "recovery" }
  | { status: "invite"; invitee: Invitee };

export const clearPendingLink = (): void =>
  sessionStorage.removeItem(PENDING_LINK_KEY);

export const replacePendingLink = (search: string): void => {
  const params = new URLSearchParams(search);
  const accessToken = params.get("access_token");
  const refreshToken = params.get("refresh_token");
  if (!accessToken || !refreshToken) {
    clearPendingLink();
    return;
  }
  const link: PendingLink = {
    accessToken,
    refreshToken,
    type: params.get("type") === "invite" ? "invite" : "recovery",
  };
  sessionStorage.setItem(PENDING_LINK_KEY, JSON.stringify(link));
};

export const readPendingLink = (): PendingLink | undefined => {
  const saved = sessionStorage.getItem(PENDING_LINK_KEY);
  return saved == null ? undefined : JSON.parse(saved);
};

export const isRejectedLink = (error: unknown): boolean =>
  isAuthSessionMissingError(error) ||
  (isAuthApiError(error) &&
    (error.status === 401 ||
      error.status === 403 ||
      error.code?.startsWith("refresh_token_") === true));

// The shared client would sign the person in before they choose a password.
export const loadLink = async ({
  accessToken,
  type,
}: PendingLink): Promise<LinkContent> => {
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
      global: { headers: { Authorization: `Bearer ${accessToken}` } },
    },
  );

  const { data, error } = await client.auth.getUser(accessToken);
  if (isRejectedLink(error)) return { status: "expired" };
  if (error) throw error;
  if (type === "recovery") return { status: "recovery" };

  const { data: sale, error: saleError } = await client
    .from("sales")
    .select("first_name, last_name, avatar, disabled")
    .eq("user_id", data.user.id)
    .maybeSingle<
      Pick<Sale, "first_name" | "last_name" | "avatar" | "disabled">
    >();
  if (saleError) throw saleError;
  if (sale == null || sale.disabled) return { status: "expired" };

  const { first_name, last_name, avatar } = sale;
  return {
    status: "invite",
    invitee: { first_name, last_name, avatar, email: data.user.email ?? "" },
  };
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
