import {
  GOOGLE_READ_SCOPES,
  GoogleConsentError,
  isAllowedDomain,
  parseAccountEmail,
  type GoogleConnectConfig,
  type GoogleGrant,
  type GoogleOAuthProvider,
} from "../_shared/googleConsent.ts";
import { isSyntheticEmail } from "../_shared/syntheticEmail.ts";

const CODE_PREFIX = "simulated:";
const ACCESS_TOKEN_PREFIX = "SYNTH-TEST-ACCESS-";
const REFRESH_TOKEN_PREFIX = "SYNTH-TEST-REFRESH-";
const GRANT_TTL_MS = 60 * 60 * 1000;
const LOOPBACK_HOST = /^(localhost|127(\.\d+){3}|\[::1\])$/;

const PROVIDER_ERROR = { ok: false, reason: "provider_error" } as const;

const isLoopbackUrl = (raw: string): boolean => {
  if (!URL.canParse(raw)) return false;
  const { protocol, hostname, username, password } = new URL(raw);
  return (
    ["http:", "https:"].includes(protocol) &&
    LOOPBACK_HOST.test(hostname) &&
    !username &&
    !password
  );
};

export const isSimulationConfig = ({
  designatedAccounts,
  allowedDomains,
  allowedRedirectUris,
  authorizationEndpoint,
}: GoogleConnectConfig): boolean =>
  designatedAccounts.every(isSyntheticEmail) &&
  allowedDomains.every((domain) => isSyntheticEmail(`x@${domain}`)) &&
  allowedRedirectUris.every(isLoopbackUrl) &&
  isLoopbackUrl(authorizationEndpoint);

export const simulateConsent = (
  params: URLSearchParams,
  config: GoogleConnectConfig,
  maxStateLength: number,
): { accountEmail: string; location: string } => {
  const redirectUri = params.get("redirect_uri") ?? "";
  if (!config.allowedRedirectUris.includes(redirectUri)) {
    throw new GoogleConsentError("redirect_uri_not_allowed");
  }
  const accountEmail = parseAccountEmail(params.get("login_hint") ?? "");
  const state = params.get("state");
  if (
    !accountEmail ||
    !state ||
    state.length > maxStateLength ||
    params.get("client_id") !== config.clientId ||
    params.get("response_type") !== "code" ||
    params.get("scope") !== GOOGLE_READ_SCOPES.join(" ")
  ) {
    throw new GoogleConsentError("invalid_input");
  }
  if (
    !config.designatedAccounts.includes(accountEmail) &&
    !isAllowedDomain(accountEmail, config)
  ) {
    throw new GoogleConsentError("account_not_designated");
  }

  const target = new URL(redirectUri);
  target.searchParams.set("code", `${CODE_PREFIX}${accountEmail}`);
  target.searchParams.set("state", state);
  return { accountEmail, location: target.toString() };
};

const isSimulatedGrant = ({ accessToken }: GoogleGrant) =>
  accessToken.startsWith(ACCESS_TOKEN_PREFIX);

export const createTestGoogleProvider = (
  now: () => Date,
): GoogleOAuthProvider => ({
  async exchangeCode({ code, redirectUri }) {
    if (!code.startsWith(CODE_PREFIX) || !isLoopbackUrl(redirectUri)) {
      return PROVIDER_ERROR;
    }
    const email = code.slice(CODE_PREFIX.length);
    if (!isSyntheticEmail(email)) return PROVIDER_ERROR;
    return {
      ok: true,
      identity: {
        email,
        emailVerified: true,
        subject: `simulated-subject:${email}`,
      },
      scopes: GOOGLE_READ_SCOPES,
      grant: {
        accessToken: `${ACCESS_TOKEN_PREFIX}${crypto.randomUUID()}`,
        refreshToken: `${REFRESH_TOKEN_PREFIX}${crypto.randomUUID()}`,
        expiresAt: new Date(now().getTime() + GRANT_TTL_MS).toISOString(),
      },
    };
  },
  async revokeGrant(grant) {
    return isSimulatedGrant(grant) ? { ok: true } : PROVIDER_ERROR;
  },
  async readWithGrant({ accountEmail, grant }) {
    return isSyntheticEmail(accountEmail) && isSimulatedGrant(grant)
      ? { ok: true, data: [] }
      : PROVIDER_ERROR;
  },
});
