import type { Session, SupabaseClient } from "@supabase/supabase-js";

import {
  createGoogleClient,
  forgetGoogleAttempt,
  hasGoogleAttempt,
} from "./googleClient";
import { isSignInReturn, removeOAuthReturn } from "./oauthReturn";
import { setSignInNotice } from "./signInNotice";

const GOOGLE_SIGN_IN_KEY = "aut0.crm.google_sign_in";

type SignIn = (session: Session) => Promise<unknown>;

/** An attempt that ended or was replaced must not claim a later code without a state. */
export const abandonGoogleSignIn = (): void =>
  forgetGoogleAttempt(GOOGLE_SIGN_IN_KEY);

export const startGoogleSignIn = (): SupabaseClient => {
  abandonGoogleSignIn();
  return createGoogleClient(GOOGLE_SIGN_IN_KEY);
};

export const hasGoogleSignInAttempt = (): boolean =>
  hasGoogleAttempt(GOOGLE_SIGN_IN_KEY);

const takeCode = (): string | null => {
  if (!hasGoogleSignInAttempt() || !isSignInReturn()) return null;
  const code = new URLSearchParams(window.location.search).get("code");
  if (code) removeOAuthReturn();
  return code;
};

const signInWithCode = async (code: string, signIn: SignIn): Promise<void> => {
  try {
    const { auth } = createGoogleClient(GOOGLE_SIGN_IN_KEY);
    const { data, error } = await auth.exchangeCodeForSession(code);
    if (error) throw error;
    await signIn(data.session);
  } catch {
    setSignInNotice("sign_in_failed");
  } finally {
    abandonGoogleSignIn();
  }
};

/** A code works once, so simultaneous auth checks wait for the same exchange. */
let runningExchange: Promise<void> | undefined;

export const finishGoogleSignIn = async (signIn: SignIn): Promise<void> => {
  const code = takeCode();
  if (code) {
    runningExchange = signInWithCode(code, signIn).finally(() => {
      runningExchange = undefined;
    });
  }
  await runningExchange;
};
