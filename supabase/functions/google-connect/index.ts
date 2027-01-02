import {
  AuthMiddleware,
  PrincipalMiddleware,
  UserMiddleware,
} from "../_shared/authentication.ts";
import { corsHeaders, OptionsMiddleware } from "../_shared/cors.ts";
import {
  completeConnection,
  disconnectConnection,
  GoogleConsentError,
  isGoogleCapability,
  listConnections,
  parseAccountEmail,
  readGrantedScopes,
  startConnection,
  toAccountId,
  verifyRead,
  type GoogleCapability,
  type GoogleConnectConfig,
  type GoogleConsentDeps,
  type GoogleOAuthProvider,
} from "../_shared/googleConsent.ts";
import { createVaultConsentStore } from "../_shared/googleConsentStore.ts";
import type { Principal } from "../_shared/principal.ts";
import { createErrorResponse } from "../_shared/utils.ts";
import { createLiveGoogleProvider, isLiveConfig } from "./liveProvider.ts";
import {
  createTestGoogleProvider,
  isSimulationConfig,
  renderSimulatedConsentPage,
  simulateConsent,
} from "./testProvider.ts";

const MAX_INPUT_LENGTH = 4096;
const SIMULATED_CONSENT_PATH = "/google-connect/simulated-consent";
const CONSENT_PAGE_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  Vary: "Accept",
  "Content-Security-Policy":
    "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

type GetEnv = (name: string) => string | undefined;

type GoogleConnectMode = "disabled" | "test" | "live";

const parseConnectMode = (getEnv: GetEnv): GoogleConnectMode => {
  const mode = getEnv("GOOGLE_CONNECT_MODE")?.trim();
  if (!mode) return "disabled";
  if (mode !== "test" && mode !== "live") {
    throw new GoogleConsentError("config_invalid");
  }
  return mode;
};

const splitList = (raw: string | undefined) =>
  (raw ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

/** Both account lists may be empty: only a read can do without one. */
const loadGoogleReadConfig = (getEnv: GetEnv): GoogleConnectConfig => {
  const mode = parseConnectMode(getEnv);
  const accounts = splitList(getEnv("GOOGLE_DESIGNATED_ACCOUNTS"));
  const designatedAccounts = accounts
    .map(parseAccountEmail)
    .filter((email) => email !== null);
  const allowedDomains = splitList(getEnv("GOOGLE_ALLOWED_DOMAINS")).map(
    (domain) => domain.toLowerCase(),
  );
  const allowedRedirectUris = splitList(getEnv("GOOGLE_ALLOWED_REDIRECT_URIS"));
  const clientId = getEnv("GOOGLE_OAUTH_CLIENT_ID")?.trim();
  const authorizationEndpoint = getEnv("GOOGLE_OAUTH_AUTH_URL")?.trim();
  if (
    designatedAccounts.length !== accounts.length ||
    !allowedDomains.every((domain) => parseAccountEmail(`x@${domain}`)) ||
    allowedRedirectUris.length === 0 ||
    !clientId ||
    !authorizationEndpoint ||
    !URL.canParse(authorizationEndpoint)
  ) {
    throw new GoogleConsentError("config_invalid");
  }
  const config = {
    designatedAccounts,
    allowedDomains,
    allowedRedirectUris,
    clientId,
    authorizationEndpoint,
  };
  if (mode === "test" && !isSimulationConfig(config)) {
    throw new GoogleConsentError("config_invalid");
  }
  const hasClientSecret = Boolean(getEnv("GOOGLE_OAUTH_CLIENT_SECRET")?.trim());
  if (mode === "live" && !(hasClientSecret && isLiveConfig(config))) {
    throw new GoogleConsentError("config_invalid");
  }
  return config;
};

export const loadGoogleConsentConfig = (
  getEnv: GetEnv,
): GoogleConnectConfig => {
  const config = loadGoogleReadConfig(getEnv);
  if (
    config.designatedAccounts.length === 0 &&
    config.allowedDomains.length === 0
  ) {
    throw new GoogleConsentError("config_invalid");
  }
  return config;
};

export { createVaultConsentStore };

const refuse = async () => ({ ok: false, reason: "provider_error" }) as const;

const unavailableProvider: GoogleOAuthProvider = {
  exchangeCode: refuse,
  refreshGrant: refuse,
  revokeGrant: refuse,
  readWithGrant: refuse,
  mintScopedAccessToken: refuse,
};

type ConsentCommand =
  | { action: "list" }
  | {
      action: "start";
      accountEmail: string;
      redirectUri: string;
      capabilities?: GoogleCapability[];
    }
  | { action: "callback"; state: string; code: string }
  | { action: "verify_read" | "disconnect"; accountEmail: string };

const parseCommand = async (req: Request): Promise<ConsentCommand> => {
  if (req.method === "GET") return { action: "list" };

  const body: Record<string, unknown> | null = await req
    .json()
    .catch(() => null);
  const readText = (field: string) => {
    const value = body?.[field];
    if (
      typeof value !== "string" ||
      !value.trim() ||
      value.length > MAX_INPUT_LENGTH
    ) {
      throw new GoogleConsentError("invalid_input");
    }
    return value;
  };
  const readEmail = () => {
    const email = parseAccountEmail(readText("accountEmail"));
    if (!email) throw new GoogleConsentError("invalid_input");
    return email;
  };
  const readCapabilities = () => {
    const value = body?.capabilities;
    if (value === undefined) return undefined;
    if (
      !Array.isArray(value) ||
      value.length === 0 ||
      !value.every(isGoogleCapability)
    ) {
      throw new GoogleConsentError("invalid_input");
    }
    return value;
  };

  const action = body?.action;
  switch (action) {
    case "start":
      return {
        action,
        accountEmail: readEmail(),
        redirectUri: readText("redirectUri"),
        capabilities: readCapabilities(),
      };
    case "callback":
      return { action, state: readText("state"), code: readText("code") };
    case "verify_read":
    case "disconnect":
      return { action, accountEmail: readEmail() };
    default:
      throw new GoogleConsentError("invalid_input");
  }
};

type GoogleConnectDeps = Pick<GoogleConsentDeps, "store" | "now"> & {
  getEnv: GetEnv;
  providers: Record<GoogleConnectMode, GoogleOAuthProvider>;
};

const loadConsentDeps = (
  { getEnv, providers, ...deps }: GoogleConnectDeps,
  loadConfig = loadGoogleConsentConfig,
): GoogleConsentDeps => ({
  ...deps,
  config: loadConfig(getEnv),
  provider: providers[parseConnectMode(getEnv)],
});

const loadDepsDespiteBrokenConfig = (deps: GoogleConnectDeps) => {
  try {
    return loadConsentDeps(deps);
  } catch {
    return { ...deps, provider: deps.providers.disabled };
  }
};

const runCommand = async (
  command: ConsentCommand,
  principal: Principal,
  deps: GoogleConnectDeps,
) => {
  if (command.action === "disconnect") {
    return disconnectConnection(
      principal,
      command.accountEmail,
      loadDepsDespiteBrokenConfig(deps),
    );
  }
  if (command.action === "list") {
    const readDeps = loadConsentDeps(deps, loadGoogleReadConfig);
    return { connections: await listConnections(principal, readDeps) };
  }
  const consentDeps = loadConsentDeps(deps);
  switch (command.action) {
    case "start":
      return startConnection(principal, command, consentDeps);
    case "callback":
      return {
        connection: await completeConnection(principal, command, consentDeps),
      };
    case "verify_read":
      return {
        connection: await verifyRead(
          principal,
          command.accountEmail,
          consentDeps,
        ),
      };
  }
};

const toRedactedError = (error: unknown): GoogleConsentError =>
  error instanceof GoogleConsentError
    ? error
    : new GoogleConsentError("storage_error");

const respond = async (
  req: Request,
  principal: Principal,
  deps: GoogleConnectDeps,
): Promise<Response> => {
  const event: Record<string, string> = {
    action: "invalid",
    actorUserId: principal.userId,
    occurredAt: deps.now().toISOString(),
  };
  try {
    const command = await parseCommand(req);
    event.action = command.action;
    if ("accountEmail" in command) {
      event.accountId = await toAccountId(command.accountEmail);
    }
    const data = await runCommand(command, principal, deps);
    if ("connection" in data && data.connection) {
      event.accountId = data.connection.accountId;
      event.status = data.connection.status;
    }
    if ("providerRevocation" in data) {
      event.providerRevocation = data.providerRevocation;
    }
    console.warn("google-connect", JSON.stringify({ ...event, outcome: "ok" }));
    return new Response(JSON.stringify({ data }), {
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        ...corsHeaders,
      },
    });
  } catch (error) {
    const { status, message, code } = toRedactedError(error);
    console.error(
      "google-connect",
      JSON.stringify({ ...event, outcome: "refused", code }),
    );
    return createErrorResponse(status, message, { code });
  }
};

const respondToSimulatedConsent = async (
  req: Request,
  { getEnv, store, now }: GoogleConnectDeps,
): Promise<Response> => {
  const event: Record<string, string> = {
    action: "simulated_consent",
    occurredAt: now().toISOString(),
  };
  try {
    if (parseConnectMode(getEnv) !== "test") {
      return createErrorResponse(404, "Not Found");
    }
    if (req.method !== "GET") {
      return createErrorResponse(405, "Method Not Allowed");
    }
    const consent = await simulateConsent(
      new URL(req.url).searchParams,
      loadGoogleConsentConfig(getEnv),
      MAX_INPUT_LENGTH,
      (email) => readGrantedScopes(store, email),
    );
    event.accountId = await toAccountId(consent.accountEmail);
    console.warn("google-connect", JSON.stringify({ ...event, outcome: "ok" }));
    if (req.headers.get("Accept")?.includes("text/html")) {
      return new Response(renderSimulatedConsentPage(consent), {
        headers: CONSENT_PAGE_HEADERS,
      });
    }
    return new Response(null, {
      status: 302,
      headers: {
        Location: consent.location,
        "Cache-Control": "no-store",
        Vary: "Accept",
      },
    });
  } catch (error) {
    const { status, message, code } = toRedactedError(error);
    console.error(
      "google-connect",
      JSON.stringify({ ...event, outcome: "refused", code }),
    );
    return createErrorResponse(status, message, { code });
  }
};

export const createGoogleConnectHandler =
  (deps: GoogleConnectDeps) =>
  async (req: Request): Promise<Response> =>
    OptionsMiddleware(req, async (req) => {
      // A browser navigation carries no Authorization header.
      if (new URL(req.url).pathname.endsWith(SIMULATED_CONSENT_PATH)) {
        return respondToSimulatedConsent(req, deps);
      }
      return AuthMiddleware(req, (req) =>
        UserMiddleware(req, async (req, user) => {
          if (req.method !== "GET" && req.method !== "POST") {
            return createErrorResponse(405, "Method Not Allowed");
          }
          return PrincipalMiddleware(req.method === "GET" ? "read" : "edit")(
            req,
            user,
            (req, principal) => respond(req, principal, deps),
          );
        }),
      );
    });

const now = () => new Date();
const getEnv: GetEnv = (name) => Deno.env.get(name);

Deno.serve(
  createGoogleConnectHandler({
    getEnv,
    store: createVaultConsentStore(),
    providers: {
      disabled: unavailableProvider,
      test: createTestGoogleProvider(now),
      live: createLiveGoogleProvider({ getEnv, now }),
    },
    now,
  }),
);
