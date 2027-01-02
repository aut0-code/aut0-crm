import { z } from "../_vendor/esm/zod.js";
import type {
  GoogleConnectConfig,
  GoogleGrant,
  GoogleOAuthProvider,
} from "../_shared/googleConsent.ts";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo";
const PROFILE_URL = "https://gmail.googleapis.com/gmail/v1/users/me/profile";
const REQUEST_TIMEOUT_MS = 10_000;

const LOOPBACK_HOST =
  /^(?:(?:.+\.)?localhost\.?|127(?:\.\d+){3}|\[::1\]|\[::ffff:7f[\da-f]{2}:[\da-f]{1,4}\])$/;

const PROVIDER_ERROR = { ok: false, reason: "provider_error" } as const;
const REVOKED = { ok: false, reason: "revoked" } as const;

const tokenSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().positive(),
  refresh_token: z.string().min(1).optional(),
  scope: z.string().default(""),
});
const invalidGrantSchema = z.object({ error: z.literal("invalid_grant") });
const userinfoSchema = z.object({
  sub: z.string().min(1),
  email: z.string().min(1),
  email_verified: z.boolean(),
});
const profileSchema = z.object({ emailAddress: z.string().min(1) });

const isLiveUrl = (raw: string): boolean => {
  if (!URL.canParse(raw) || raw.includes("#")) return false;
  const { protocol, hostname, username, password } = new URL(raw);
  return (
    protocol === "https:" &&
    !LOOPBACK_HOST.test(hostname) &&
    !username &&
    !password
  );
};

export const isLiveConfig = ({
  allowedRedirectUris,
  authorizationEndpoint,
}: GoogleConnectConfig): boolean =>
  allowedRedirectUris.length > 0 &&
  [...allowedRedirectUris, authorizationEndpoint].every(isLiveUrl);

const redacted =
  <Args extends unknown[], Result>(call: (...args: Args) => Promise<Result>) =>
  async (...args: Args): Promise<Result | typeof PROVIDER_ERROR> => {
    try {
      return await call(...args);
    } catch {
      return PROVIDER_ERROR;
    }
  };

export const createLiveGoogleProvider = (options: {
  fetch?: typeof globalThis.fetch;
  getEnv: (name: string) => string | undefined;
  now?: () => Date;
}): Required<GoogleOAuthProvider> => {
  const request = (url: string, init: RequestInit) =>
    (options.fetch ?? globalThis.fetch)(url, {
      ...init,
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

  const postForm = (url: string, form: Record<string, string>) =>
    request(url, { method: "POST", body: new URLSearchParams(form) });

  const getWithToken = (url: string, accessToken: string) =>
    request(url, { headers: { Authorization: `Bearer ${accessToken}` } });

  const requireEnv = (name: string) => {
    const value = options.getEnv(name)?.trim();
    if (!value) throw new Error(`${name} is not set`);
    return value;
  };

  const requestTokens = (form: Record<string, string>) =>
    postForm(TOKEN_URL, {
      ...form,
      client_id: requireEnv("GOOGLE_OAUTH_CLIENT_ID"),
      client_secret: requireEnv("GOOGLE_OAUTH_CLIENT_SECRET"),
    });

  const readTokens = async (response: Response) => {
    const tokens = tokenSchema.parse(await response.json());
    const receivedAt = options.now?.() ?? new Date();
    const grant: GoogleGrant = {
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token ?? null,
      expiresAt: new Date(
        receivedAt.getTime() + tokens.expires_in * 1000,
      ).toISOString(),
    };
    return { grant, scopes: tokens.scope.split(" ").filter(Boolean) };
  };

  const requestRefresh = async (
    refreshToken: string,
    form: Record<string, string> = {},
  ) => {
    const response = await requestTokens({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      ...form,
    });
    if (response.status === 400) {
      invalidGrantSchema.parse(await response.json());
      return REVOKED;
    }
    if (!response.ok) return PROVIDER_ERROR;
    return { ok: true as const, ...(await readTokens(response)) };
  };

  return {
    exchangeCode: redacted(async ({ code, redirectUri, codeVerifier }) => {
      const tokenResponse = await requestTokens({
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        code_verifier: codeVerifier,
      });
      if (!tokenResponse.ok) return PROVIDER_ERROR;
      const { grant, scopes } = await readTokens(tokenResponse);

      const userinfoResponse = await getWithToken(
        USERINFO_URL,
        grant.accessToken,
      );
      if (!userinfoResponse.ok) return PROVIDER_ERROR;
      const { sub, email, email_verified } = userinfoSchema.parse(
        await userinfoResponse.json(),
      );
      return {
        ok: true,
        identity: { email, emailVerified: email_verified, subject: sub },
        scopes,
        grant,
      };
    }),

    refreshGrant: redacted(async ({ refreshToken }) => {
      if (!refreshToken) return REVOKED;
      const refreshed = await requestRefresh(refreshToken);
      if (!refreshed.ok) return refreshed;
      const { grant } = refreshed;
      return {
        ok: true,
        grant: { ...grant, refreshToken: grant.refreshToken ?? refreshToken },
      };
    }),

    revokeGrant: redacted(async ({ refreshToken, accessToken }) => {
      const token = refreshToken || accessToken;
      if (!token) return PROVIDER_ERROR;
      const response = await postForm(REVOKE_URL, { token });
      await response.body?.cancel().catch(() => undefined);
      return response.ok ? { ok: true } : PROVIDER_ERROR;
    }),

    readWithGrant: redacted(async ({ grant }) => {
      const response = await getWithToken(PROFILE_URL, grant.accessToken);
      if (response.status === 401) return REVOKED;
      if (!response.ok) return PROVIDER_ERROR;
      profileSchema.parse(await response.json());
      return { ok: true, data: {} };
    }),

    mintScopedAccessToken: redacted(async ({ refreshToken }, scope) => {
      if (!refreshToken) return REVOKED;
      const minted = await requestRefresh(refreshToken, { scope });
      if (!minted.ok) return minted;
      const { accessToken, expiresAt } = minted.grant;
      return { ok: true, accessToken, expiresAt, scopes: minted.scopes };
    }),
  };
};
