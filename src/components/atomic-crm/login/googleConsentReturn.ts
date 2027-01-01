import { HttpError } from "ra-core";

import {
  completeGoogleConnection,
  parseGoogleConsentReturn,
  stripGoogleConsentParams,
  type GoogleConsentReturn,
} from "../providers/supabase/workspace-access";
import { abandonGoogleSignIn, hasGoogleSignInAttempt } from "./googleSignIn";
import { isSignInReturn, removeOAuthReturn } from "./oauthReturn";

const PENDING_CONSENT_KEY = "aut0.crm.google_consent";

type PendingConsent =
  | { status: "started"; state: string; returnHash: string }
  | { status: "captured"; consentReturn: GoogleConsentReturn };

const savePendingConsent = (consent: PendingConsent): void =>
  sessionStorage.setItem(PENDING_CONSENT_KEY, JSON.stringify(consent));

const readPendingConsent = (): PendingConsent | null =>
  JSON.parse(sessionStorage.getItem(PENDING_CONSENT_KEY) ?? "null");

export const rememberGoogleConsent = (
  state: string,
  returnHash: string,
): void => savePendingConsent({ status: "started", state, returnHash });

/**
 * Google returns to the app root. This must run after catchGoogleReturn, and
 * before the shared Supabase client, which reads an error in the address as its
 * own failed sign-in.
 */
export const catchGoogleConsentReturn = (): void => {
  const { pathname, search, hash } = window.location;
  const params = new URLSearchParams(search);
  if (!params.has("state")) {
    if (params.has("error") && isSignInReturn()) abandonGoogleSignIn();
    const isSignInCode = isSignInReturn() && hasGoogleSignInAttempt();
    if (params.has("code") && !isSignInCode) removeOAuthReturn();
    return;
  }

  const pending = readPendingConsent();
  const consentReturn = parseGoogleConsentReturn(search);
  let nextHash = hash;
  if (
    consentReturn &&
    pending?.status === "started" &&
    pending.state === consentReturn.state
  ) {
    savePendingConsent({ status: "captured", consentReturn });
    nextHash = pending.returnHash;
  }
  window.history.replaceState(
    window.history.state,
    "",
    stripGoogleConsentParams({ pathname, search, hash: nextHash }),
  );
};

let settledConsent:
  | {
      consentReturn: GoogleConsentReturn;
      outcome: Promise<string | null>;
      isReported: boolean;
    }
  | undefined;

export const readCapturedConsent = (): GoogleConsentReturn | null => {
  if (settledConsent && !settledConsent.isReported) {
    return settledConsent.consentReturn;
  }
  const pending = readPendingConsent();
  return pending?.status === "captured" ? pending.consentReturn : null;
};

/**
 * A consent code works once. It leaves the storage before it is sent, so a reload
 * cannot send it again, and every page of this load shares one request. A page that
 * read the return before another one reported it gets null: nothing is left to say.
 */
export const settleConsentReturn = (
  consentReturn: GoogleConsentReturn,
): Promise<string | null> => {
  if (settledConsent?.consentReturn.state === consentReturn.state) {
    return settledConsent.outcome;
  }

  sessionStorage.removeItem(PENDING_CONSENT_KEY);
  const outcome =
    consentReturn.kind === "code"
      ? completeGoogleConnection(consentReturn)
      : Promise.reject(
          new HttpError("Google refused consent", 400, {
            code: consentReturn.error,
          }),
        );
  settledConsent = { consentReturn, outcome, isReported: false };
  return outcome;
};

export const markConsentReported = (): void => {
  if (!settledConsent) return;
  settledConsent = {
    ...settledConsent,
    outcome: Promise.resolve(null),
    isReported: true,
  };
};
