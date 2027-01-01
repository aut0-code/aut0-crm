import type { Session, SupabaseClient } from "@supabase/supabase-js";

import { createGoogleClient, forgetGoogleAttempt } from "./googleClient";
import {
  clearPendingLink,
  loadLink,
  readPendingLink,
  savePendingLink,
  type GoogleReturn,
  type LinkContent,
} from "./invitation";
import { isSignInReturn, removeOAuthReturn } from "./oauthReturn";

const GOOGLE_ATTEMPT_KEY = "aut0.crm.google_invitation";
const INVITATION_HASH = "#/set-password";

export type OpenedLink =
  | Exclude<LinkContent, { status: "invite" }>
  | (Extract<LinkContent, { status: "invite" }> & {
      google?: "mismatch" | "failed";
    })
  | { status: "joined" };

export const startGoogleInvitation = (): SupabaseClient => {
  forgetGoogleAttempt(GOOGLE_ATTEMPT_KEY);
  savePendingLink({ ...readPendingLink(), google: "started" });
  return createGoogleClient(GOOGLE_ATTEMPT_KEY);
};

const forgetGoogleReturn = (): void =>
  savePendingLink({ ...readPendingLink(), google: undefined });

/** Another sign-in must not have its response taken for the invitation's. */
export const abandonGoogleInvitation = (): void => {
  forgetGoogleAttempt(GOOGLE_ATTEMPT_KEY);
  if (readPendingLink().google) forgetGoogleReturn();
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

/**
 * The page is replaced when a phone rotates into the other layout, but a code
 * works once: every page of this load shares one answer until one has shown it.
 */
let openedReturn: Promise<OpenedLink> | undefined;

/** Google returns to the app root, so this must run before the router starts. */
export const catchGoogleReturn = (): void => {
  const pendingLink = readPendingLink();
  if (pendingLink.google !== "started") return;

  const google = isSignInReturn()
    ? parseGoogleReturn(window.location.search)
    : undefined;
  savePendingLink({ ...pendingLink, google });
  if (!google) return;
  openedReturn = undefined;
  removeOAuthReturn(INVITATION_HASH);
};

/** False once the person left the page or opened another link. */
const isAwaitingCode = (code: string): boolean => {
  const { google } = readPendingLink();
  return (
    window.location.hash.startsWith(INVITATION_HASH) &&
    typeof google === "object" &&
    google.result === "code" &&
    google.code === code
  );
};

const joinWithGoogle = async (
  code: string,
  userId: string,
  signIn: (session: Session) => Promise<unknown>,
): Promise<"joined" | "mismatch" | "failed" | undefined> => {
  const { auth } = createGoogleClient(GOOGLE_ATTEMPT_KEY);
  try {
    const { data, error } = await auth.exchangeCodeForSession(code);
    if (error) return "failed";
    // The database only accepts a Google address equal to the member's own, so
    // the same member means that Google verified the invited address.
    const isInvitee = data.user.id === userId;
    if (!isInvitee || !isAwaitingCode(code)) {
      await auth.signOut({ scope: "local" });
      return isInvitee ? undefined : "mismatch";
    }
    await signIn(data.session);
    return "joined";
  } catch {
    return "failed";
  } finally {
    forgetGoogleAttempt(GOOGLE_ATTEMPT_KEY);
  }
};

const openGoogleReturn = async (
  google: GoogleReturn,
  signIn: (session: Session) => Promise<unknown>,
): Promise<OpenedLink> => {
  const link = await loadLink();
  if (link.status !== "invite") return link;

  switch (google.result) {
    case "code": {
      const outcome = await joinWithGoogle(google.code, link.userId, signIn);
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

export const openInvitationLink = async (
  signIn: (session: Session) => Promise<unknown>,
  signal: AbortSignal,
): Promise<OpenedLink> => {
  const { google } = readPendingLink();
  if (google == null || google === "started") return loadLink();

  openedReturn ??= openGoogleReturn(google, signIn);
  try {
    const link = await openedReturn;
    if (signal.aborted) return link;
    if (link.status === "joined") clearPendingLink();
    else forgetGoogleReturn();
    return link;
  } finally {
    if (!signal.aborted) openedReturn = undefined;
  }
};
