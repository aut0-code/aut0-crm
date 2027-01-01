import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import { config } from "../root/config";

/**
 * Keeps whoever Google signs in out of the shared client, and so out of the app
 * and its other tabs, and brings them back with a code instead of tokens.
 */
export const createGoogleClient = (storageKey: string): SupabaseClient =>
  createClient(config.supabaseUrl!, config.supabasePublishableKey!, {
    auth: {
      flowType: "pkce",
      storage: sessionStorage,
      storageKey,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

const findAttemptKeys = (storageKey: string): string[] =>
  Object.keys(sessionStorage).filter((key) => key.startsWith(storageKey));

export const hasGoogleAttempt = (storageKey: string): boolean =>
  findAttemptKeys(storageKey).length > 0;

export const forgetGoogleAttempt = (storageKey: string): void =>
  findAttemptKeys(storageKey).forEach((key) => sessionStorage.removeItem(key));
