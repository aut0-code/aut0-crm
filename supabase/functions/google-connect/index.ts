import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { sql } from "https://esm.sh/kysely@0.27.2";
import {
  AuthMiddleware,
  PrincipalMiddleware,
  UserMiddleware,
} from "../_shared/authentication.ts";
import { corsHeaders, OptionsMiddleware } from "../_shared/cors.ts";
import { db } from "../_shared/db.ts";
import {
  completeConnection,
  disconnectConnection,
  executeGoogleRead,
  GoogleConsentError,
  listConnections,
  parseAccountEmail,
  startConnection,
  toAccountId,
  type GoogleConsentConfig,
  type GoogleConsentDeps,
  type GoogleConsentStore,
  type GoogleOAuthProvider,
  type RestrictedKind,
} from "../_shared/googleConsent.ts";
import type { Principal } from "../_shared/principal.ts";
import { createErrorResponse } from "../_shared/utils.ts";
import {
  createTestGoogleProvider,
  isSimulationConfig,
  simulateConsent,
} from "./testProvider.ts";

const MAX_INPUT_LENGTH = 4096;
const SIMULATED_CONSENT_PATH = "/google-connect/simulated-consent";

type GetEnv = (name: string) => string | undefined;

type GoogleConnectMode = "disabled" | "test";

const parseConnectMode = (getEnv: GetEnv): GoogleConnectMode => {
  const mode = getEnv("GOOGLE_CONNECT_MODE")?.trim();
  if (!mode) return "disabled";
  if (mode !== "test") throw new GoogleConsentError("config_invalid");
  return mode;
};

const splitList = (raw: string | undefined) =>
  (raw ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

/** The designated accounts may be empty: only a read can do without one. */
const loadGoogleReadConfig = (getEnv: GetEnv): GoogleConsentConfig => {
  const mode = parseConnectMode(getEnv);
  const accounts = splitList(getEnv("GOOGLE_DESIGNATED_ACCOUNTS"));
  const designatedAccounts = accounts
    .map(parseAccountEmail)
    .filter((email) => email !== null);
  const allowedRedirectUris = splitList(getEnv("GOOGLE_ALLOWED_REDIRECT_URIS"));
  const clientId = getEnv("GOOGLE_OAUTH_CLIENT_ID")?.trim();
  const authorizationEndpoint = getEnv("GOOGLE_OAUTH_AUTH_URL")?.trim();
  if (
    designatedAccounts.length !== accounts.length ||
    allowedRedirectUris.length === 0 ||
    !clientId ||
    !authorizationEndpoint ||
    !URL.canParse(authorizationEndpoint)
  ) {
    throw new GoogleConsentError("config_invalid");
  }
  const config = {
    designatedAccounts,
    allowedRedirectUris,
    clientId,
    authorizationEndpoint,
  };
  if (mode === "test" && !isSimulationConfig(config)) {
    throw new GoogleConsentError("config_invalid");
  }
  return config;
};

export const loadGoogleConsentConfig = (
  getEnv: GetEnv,
): GoogleConsentConfig => {
  const config = loadGoogleReadConfig(getEnv);
  if (config.designatedAccounts.length === 0) {
    throw new GoogleConsentError("config_invalid");
  }
  return config;
};

const secretPrefix = (kind: RestrictedKind) => `crm_google_${kind}:`;

export const createVaultConsentStore = (): GoogleConsentStore => ({
  transact: (work) =>
    db.transaction().execute(async (trx) => {
      await sql`select pg_advisory_xact_lock(hashtext('crm_google_consent'))`.execute(
        trx,
      );
      const remove = async (kind: RestrictedKind, key: string) => {
        await sql`delete from vault.secrets where name = ${secretPrefix(kind) + key}`.execute(
          trx,
        );
      };
      return work({
        async get(kind, key) {
          const { rows } = await sql<{ value: string }>`
            select decrypted_secret as value from vault.decrypted_secrets
            where name = ${secretPrefix(kind) + key}
          `.execute(trx);
          return rows[0] ? JSON.parse(rows[0].value) : null;
        },
        async list(kind) {
          const prefix = secretPrefix(kind);
          const { rows } = await sql<{ name: string; value: string }>`
            select name, decrypted_secret as value from vault.decrypted_secrets
            where starts_with(name, ${prefix})
            order by name
          `.execute(trx);
          return rows.map(({ name, value }) => ({
            key: name.slice(prefix.length),
            value: JSON.parse(value),
          }));
        },
        async put(kind, key, value) {
          await remove(kind, key);
          await sql`select vault.create_secret(${JSON.stringify(value)}, ${secretPrefix(kind) + key})`.execute(
            trx,
          );
        },
        delete: remove,
      });
    }),
});

const refuse = async () => ({ ok: false, reason: "provider_error" }) as const;

const unavailableProvider: GoogleOAuthProvider = {
  exchangeCode: refuse,
  revokeGrant: refuse,
  readWithGrant: refuse,
};

type ConsentCommand =
  | { action: "list" }
  | { action: "start"; accountEmail: string; redirectUri: string }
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

  const action = body?.action;
  switch (action) {
    case "start":
      return {
        action,
        accountEmail: readEmail(),
        redirectUri: readText("redirectUri"),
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
    case "verify_read": {
      const { connection } = await executeGoogleRead(
        command.accountEmail,
        consentDeps,
      );
      return { connection };
    }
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
  { getEnv, now }: GoogleConnectDeps,
): Promise<Response> => {
  const event: Record<string, string> = {
    action: "simulated_consent",
    occurredAt: now().toISOString(),
  };
  try {
    if (parseConnectMode(getEnv) === "disabled") {
      return createErrorResponse(404, "Not Found");
    }
    if (req.method !== "GET") {
      return createErrorResponse(405, "Method Not Allowed");
    }
    const { accountEmail, location } = simulateConsent(
      new URL(req.url).searchParams,
      loadGoogleConsentConfig(getEnv),
      MAX_INPUT_LENGTH,
    );
    event.accountId = await toAccountId(accountEmail);
    console.warn("google-connect", JSON.stringify({ ...event, outcome: "ok" }));
    return new Response(null, {
      status: 302,
      headers: { Location: location, "Cache-Control": "no-store" },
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
          return PrincipalMiddleware(req.method === "GET" ? "read" : "approve")(
            req,
            user,
            (req, principal) => respond(req, principal, deps),
          );
        }),
      );
    });

const now = () => new Date();

Deno.serve(
  createGoogleConnectHandler({
    getEnv: (name) => Deno.env.get(name),
    store: createVaultConsentStore(),
    providers: {
      disabled: unavailableProvider,
      test: createTestGoogleProvider(now),
    },
    now,
  }),
);
