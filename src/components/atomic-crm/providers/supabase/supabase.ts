import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@supabase/supabase-js";
import { setSignInNotice } from "../../login/signInNotice";
import { config } from "../../root/config";

let supabaseClient: SupabaseClient | null = null;

/**
 * The client refreshes an expired session on its own and only reports that it is
 * gone, so the refusal of a banned account has to be read from the reply.
 */
const fetchAndNoticeBan: typeof fetch = async (input, init) => {
  const response = await fetch(input, init);
  const url = input instanceof Request ? input.url : String(input);
  if (!response.ok && url.includes("grant_type=refresh_token")) {
    const reply = await response
      .clone()
      .json()
      .catch(() => undefined);
    if (reply?.code === "user_banned") setSignInNotice("access_removed");
  }
  return response;
};

export const getSupabaseClient = () => {
  if (!supabaseClient) {
    supabaseClient = createClient(
      config.supabaseUrl!,
      config.supabasePublishableKey!,
      { global: { fetch: fetchAndNoticeBan } },
    );
  }
  return supabaseClient;
};
