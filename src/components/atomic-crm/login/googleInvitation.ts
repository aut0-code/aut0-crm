import {
  createClient,
  type Session,
  type SupabaseClient,
} from "@supabase/supabase-js";

import { config } from "../root/config";
import {
  clearPendingLink,
  loadLink,
  readPendingLink,
  savePendingLink,
  type GoogleReturn,
  type LinkContent,
} from "./invitation";
import { removeOAuthReturn } from "./oauthReturn";

const GOOGLE_ATTEMPT_KEY = "aut0.crm.google_invitation";

export type OpenedLink =
  | Exclude<LinkContent, { status: "invite" }>
  | (Extract<LinkContent, { status: "invite" }> & {
      google?: "mismatch" | "failed";
    })
  | { status: "joined" };

/**
 * Keeps whoever Google signs in out of the shared client, and so out of the app
 * and its other tabs, until they are known to be the invited person.
 */
const createGoogleClient = (): SupabaseClient =>
  createClient(config.supabaseUrl!, config.supabasePublishableKey!, {
    auth: {
      flowType: "pkce",
      storage: sessionStorage,
      storageKey: GOOGLE_ATTEMPT_KEY,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

const forgetGoogleAttempt = (): void =>
  Object.keys(sessionStorage)
    .filter((key) => key.startsWith(GOOGLE_ATTEMPT_KEY))
    .forEach((key) => sessionStorage.removeItem(key));

export const startGoogleInvitation = (): SupabaseClient => {
  forgetGoogleAttempt();
  savePendingLink({ ...readPendingLink(), google: "started" });
  return createGoogleClient();
};

const parseGoogleReturn = (search: string): GoogleReturn | undefined => {
  const params = new URLSearchParams(search);
  const code = params.get("code");
  if (code) return { result: "code", code };

  switch (params.get("error")) {
    case null:
      return undefined;
    case "access_denied":
      // Supabase Auth adds a code to its own refusals. Google's cancel has none.
      return { result: params.has("error_code") ? "refused" : "cancelled" };
    case "server_error":
      return { result: "refused" };
    default:
      return { result: "failed" };
  }
};

/** Google returns to the app root, so this must run before the router starts. */
export const catchGoogleReturn = (): void => {
  const pendingLink = readPendingLink();
  if (pendingLink.google !== "started") return;

  const google = parseGoogleReturn(window.location.search);
  savePendingLink({ ...pendingLink, google });
  if (google) removeOAuthReturn("#/set-password");
};

const takeGoogleReturn = (): GoogleReturn | undefined => {
  const { google, ...pendingLink } = readPendingLink();
  if (google == null || google === "started") return undefined;
  savePendingLink(pendingLink);
  return google;
};

const joinWithGoogle = async (
  code: string,
  userId: string,
  signIn: (session: Session) => Promise<unknown>,
  signal: AbortSignal,
): Promise<"joined" | "mismatch" | "failed"> => {
  const { auth } = createGoogleClient();
  try {
    const { data, error } = await auth.exchangeCodeForSession(code);
    if (error) return "failed";
    // The database only accepts a Google address equal to the member's own, so
    // the same member means that Google verified the invited address.
    if (signal.aborted || data.user.id !== userId) {
      await auth.signOut({ scope: "local" });
      return "mismatch";
    }
    await signIn(data.session);
    clearPendingLink();
    return "joined";
  } catch {
    return "failed";
  } finally {
    forgetGoogleAttempt();
  }
};

export const openInvitationLink = async (
  signIn: (session: Session) => Promise<unknown>,
  signal: AbortSignal,
): Promise<OpenedLink> => {
  const link = await loadLink();
  if (signal.aborted || link.status !== "invite") return link;

  const google = takeGoogleReturn();
  switch (google?.result) {
    case "code": {
      const outcome = await joinWithGoogle(
        google.code,
        link.userId,
        signIn,
        signal,
      );
      return outcome === "joined"
        ? { status: "joined" }
        : { ...link, google: outcome };
    }
    case "refused":
      return { ...link, google: "mismatch" };
    case "failed":
      return { ...link, google: "failed" };
    default:
      return link;
  }
};
