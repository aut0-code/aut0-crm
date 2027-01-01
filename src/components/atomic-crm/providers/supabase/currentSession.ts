import { getSupabaseClient } from "./supabase";

export interface CurrentSession {
  userId: string;
  /** Differs between two sessions of the same user. */
  key: string;
}

// Unlike the token itself, its session_id claim survives a token refresh.
const getSessionId = (accessToken: string): string => {
  try {
    const payload = accessToken
      .split(".")[1]
      .replace(/-/g, "+")
      .replace(/_/g, "/");
    return JSON.parse(atob(payload)).session_id ?? accessToken;
  } catch {
    return accessToken;
  }
};

// Reads the stored session, which all tabs share.
export const getCurrentSession = async (): Promise<
  CurrentSession | undefined
> => {
  const { data, error } = await getSupabaseClient().auth.getSession();
  if (error || data.session == null) return undefined;

  const { user, access_token } = data.session;
  return { userId: user.id, key: `${user.id}/${getSessionId(access_token)}` };
};

// The session that sent a failed request, or undefined if nobody was signed in.
const senderKeys = new WeakMap<object, string | undefined>();

/**
 * Remembers which session sent each request that fails, because the reply can
 * arrive once another person has signed in.
 */
export const rememberSender = <T extends object>(provider: T): T =>
  Object.fromEntries(
    Object.entries(provider).map(([name, method]) => [
      name,
      typeof method === "function"
        ? async (...args: unknown[]) => {
            const sender = getCurrentSession().catch(() => undefined);
            try {
              return await method.apply(provider, args);
            } catch (error: unknown) {
              if (error instanceof Error) {
                senderKeys.set(error, (await sender)?.key);
              }
              throw error;
            }
          }
        : method,
    ]),
  ) as T;

/** False without a session: then there is no other person to keep signed in. */
export const isFromAnotherSession = async (error: object): Promise<boolean> => {
  if (!senderKeys.has(error)) return false;
  const session = await getCurrentSession();
  return session != null && session.key !== senderKeys.get(error);
};
