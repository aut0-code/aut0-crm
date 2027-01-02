import {
  GOOGLE_CAPABILITIES,
  type GoogleCapability,
} from "../_shared/googleCapabilities.ts";
import {
  GOOGLE_READ_SCOPES,
  GoogleConsentError,
  isAllowedDomain,
  parseAccountEmail,
  parseCapabilityScopes,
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

const S256_CHALLENGE = /^[\w-]{43}$/;
const CODE_VERIFIER = /^[\w.~-]{43,128}$/;
const IDENTITY_SCOPES = [
  "openid",
  "https://www.googleapis.com/auth/userinfo.email",
];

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

const toCode = (accountEmail: string, scopes: readonly string[]) => {
  const code = `${CODE_PREFIX}${accountEmail}`;
  const granted = scopes.join(" ");
  return granted === GOOGLE_READ_SCOPES.join(" ") ? code : `${code} ${granted}`;
};

const parseCode = (code: string) => {
  if (!code.startsWith(CODE_PREFIX)) return null;
  const [email, ...granted] = code.slice(CODE_PREFIX.length).split(" ");
  const scopes = granted.length > 0 ? granted : GOOGLE_READ_SCOPES;
  return isSyntheticEmail(email) ? { email, scopes } : null;
};

interface SimulatedConsent {
  accountEmail: string;
  scopes: readonly string[];
  location: string;
  cancelLocation: string;
}

const addReturnParams = (
  redirectUri: string,
  params: Record<string, string>,
): string => {
  const target = new URL(redirectUri);
  for (const [name, value] of Object.entries(params)) {
    target.searchParams.set(name, value);
  }
  return target.toString();
};

export const simulateConsent = async (
  params: URLSearchParams,
  config: GoogleConnectConfig,
  maxStateLength: number,
  readGrantedScopes: (accountEmail: string) => Promise<readonly string[]>,
): Promise<SimulatedConsent> => {
  const redirectUri = params.get("redirect_uri") ?? "";
  if (!config.allowedRedirectUris.includes(redirectUri)) {
    throw new GoogleConsentError("redirect_uri_not_allowed");
  }
  const accountEmail = parseAccountEmail(params.get("login_hint") ?? "");
  const state = params.get("state");
  const scopes = parseCapabilityScopes((params.get("scope") ?? "").split(" "));
  if (
    !accountEmail ||
    !state ||
    state.length > maxStateLength ||
    params.get("client_id") !== config.clientId ||
    params.get("response_type") !== "code" ||
    params.get("code_challenge_method") !== "S256" ||
    !S256_CHALLENGE.test(params.get("code_challenge") ?? "") ||
    !scopes?.length
  ) {
    throw new GoogleConsentError("invalid_input");
  }
  if (
    !config.designatedAccounts.includes(accountEmail) &&
    !isAllowedDomain(accountEmail, config)
  ) {
    throw new GoogleConsentError("account_not_designated");
  }

  const earlier =
    params.get("include_granted_scopes") === "true"
      ? await readGrantedScopes(accountEmail)
      : [];
  const granted = [...new Set([...earlier, ...scopes])];
  return {
    accountEmail,
    scopes,
    location: addReturnParams(redirectUri, {
      code: toCode(accountEmail, granted),
      state,
    }),
    cancelLocation: addReturnParams(redirectUri, {
      error: "access_denied",
      state,
    }),
  };
};

const CAPABILITY_LABELS: Record<GoogleCapability, string> = {
  read_mail: "Read email",
  read_calendar: "Read calendar",
  send_mail: "Send email",
  write_calendar: "Create and change calendar events",
  files: "Use the Drive files you choose",
};

const HTML_ENTITIES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (character) => HTML_ENTITIES[character]);

export const renderSimulatedConsentPage = ({
  accountEmail,
  scopes,
  location,
  cancelLocation,
}: SimulatedConsent): string => {
  const access = (Object.keys(CAPABILITY_LABELS) as GoogleCapability[])
    .filter((capability) => scopes.includes(GOOGLE_CAPABILITIES[capability]))
    .map((capability) => `<li>${CAPABILITY_LABELS[capability]}</li>`)
    .join("");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Simulated Google consent</title>
<style>
:root { color-scheme: light dark; font: 16px/1.5 system-ui, sans-serif; }
main { max-width: 26rem; margin: 10vh auto; padding: 0 1rem; overflow-wrap: anywhere; }
nav { display: flex; gap: 0.75rem; }
a { padding: 0.5rem 1rem; border: 1px solid; border-radius: 0.5rem; color: inherit; text-decoration: none; }
a:focus-visible { outline: 3px solid Highlight; outline-offset: 2px; }
</style>
</head>
<body>
<main>
<h1>Simulated Google consent</h1>
<p>aut0 CRM asks for access to <strong>${escapeHtml(accountEmail)}</strong>:</p>
<ul>${access}</ul>
<nav aria-label="Decision">
<a href="${escapeHtml(location)}">Allow</a>
<a href="${escapeHtml(cancelLocation)}">Cancel</a>
</nav>
</main>
</body>
</html>`;
};

const isSimulatedGrant = ({ accessToken }: GoogleGrant) =>
  accessToken.startsWith(ACCESS_TOKEN_PREFIX);

const issueGrant = (refreshToken: string, now: Date): GoogleGrant => ({
  accessToken: `${ACCESS_TOKEN_PREFIX}${crypto.randomUUID()}`,
  refreshToken,
  expiresAt: new Date(now.getTime() + GRANT_TTL_MS).toISOString(),
});

export const createTestGoogleProvider = (
  now: () => Date,
): GoogleOAuthProvider => ({
  async exchangeCode({ code, redirectUri, codeVerifier }) {
    const consented = parseCode(code);
    if (
      !consented ||
      !isLoopbackUrl(redirectUri) ||
      !CODE_VERIFIER.test(codeVerifier)
    ) {
      return PROVIDER_ERROR;
    }
    const { email, scopes } = consented;
    return {
      ok: true,
      identity: {
        email,
        emailVerified: true,
        subject: `simulated-subject:${email}`,
      },
      scopes: [...IDENTITY_SCOPES, ...scopes],
      grant: issueGrant(`${REFRESH_TOKEN_PREFIX}${crypto.randomUUID()}`, now()),
    };
  },
  async refreshGrant(grant) {
    const { refreshToken } = grant;
    if (!refreshToken) return { ok: false, reason: "revoked" };
    return isSimulatedGrant(grant) &&
      refreshToken.startsWith(REFRESH_TOKEN_PREFIX)
      ? { ok: true, grant: issueGrant(refreshToken, now()) }
      : PROVIDER_ERROR;
  },
  async revokeGrant(grant) {
    return isSimulatedGrant(grant) ? { ok: true } : PROVIDER_ERROR;
  },
  async readWithGrant({ accountEmail, grant }) {
    return isSyntheticEmail(accountEmail) && isSimulatedGrant(grant)
      ? { ok: true, data: [] }
      : PROVIDER_ERROR;
  },
  async mintScopedAccessToken(grant, scope) {
    if (!isSimulatedGrant(grant) || !grant.refreshToken) return PROVIDER_ERROR;
    const { accessToken, expiresAt } = issueGrant(grant.refreshToken, now());
    return { ok: true, accessToken, expiresAt, scopes: [scope] };
  },
});
