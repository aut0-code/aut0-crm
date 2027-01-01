import type { HumanPrincipal, Principal } from "./principal.ts";

export const GOOGLE_READ_SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/calendar.readonly",
] as const;

const STATE_TTL_MS = 10 * 60 * 1000;
const STATE_BYTES = 32;
const EMAIL_PATTERN = /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/;

const CONSENT_ERRORS = {
  approval_forbidden: [403, "Approval requires a designated human approver"],
  human_required: [403, "Only people can view Google connections"],
  invalid_input: [400, "Invalid request"],
  config_invalid: [503, "Google connections are not configured"],
  account_not_designated: [403, "This Google account is not designated"],
  account_owned_elsewhere: [
    409,
    "This Google account belongs to another person until they disconnect it",
  ],
  redirect_uri_not_allowed: [400, "Redirect URI is not allowed"],
  invalid_state: [400, "Unknown consent request"],
  state_expired: [400, "The consent request expired"],
  state_replayed: [409, "The consent request was already used"],
  state_actor_mismatch: [403, "The consent request belongs to someone else"],
  unverified_identity: [403, "The Google identity is not verified"],
  account_mismatch: [403, "A different Google account gave consent"],
  account_binding_conflict: [
    409,
    "Disconnect this account before connecting a different Google identity",
  ],
  subject_already_bound: [
    409,
    "This Google identity is bound to another account",
  ],
  scope_excessive: [403, "Google granted more access than allowed"],
  scope_insufficient: [403, "Google granted less access than required"],
  connection_missing: [404, "This Google account is not connected"],
  connection_disconnected: [409, "This Google account is disconnected"],
  reconnect_required: [409, "Reconnect this Google account"],
  provider_error: [502, "Google could not complete the request"],
  storage_error: [500, "The Google connection could not be processed"],
} as const satisfies Record<string, readonly [number, string]>;

export type GoogleConsentErrorCode = keyof typeof CONSENT_ERRORS;

export class GoogleConsentError extends Error {
  readonly code: GoogleConsentErrorCode;
  readonly status: number;

  constructor(code: GoogleConsentErrorCode) {
    const [status, message] = CONSENT_ERRORS[code];
    super(message);
    this.code = code;
    this.status = status;
  }
}

export type GoogleConsentConfig = {
  designatedAccounts: readonly string[];
  allowedRedirectUris: readonly string[];
  clientId: string;
  authorizationEndpoint: string;
};

export type GoogleConnectConfig = GoogleConsentConfig & {
  allowedDomains: readonly string[];
};

export type GoogleGrant = {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: string;
};

type ProviderFailure = { ok: false; reason: "revoked" | "provider_error" };

type GoogleExchange = {
  ok: true;
  identity: { email: string; emailVerified: boolean; subject: string };
  scopes: readonly string[];
  grant: GoogleGrant;
};

export type GoogleOAuthProvider = {
  exchangeCode(input: {
    code: string;
    redirectUri: string;
  }): Promise<GoogleExchange | ProviderFailure>;
  revokeGrant(grant: GoogleGrant): Promise<{ ok: true } | ProviderFailure>;
  readWithGrant(input: {
    accountEmail: string;
    grant: GoogleGrant;
  }): Promise<{ ok: true; data: unknown } | ProviderFailure>;
};

type PendingConsentState = {
  accountEmail: string;
  initiatedByUserId: string;
  redirectUri: string;
  expiresAt: string;
  isConsumed: boolean;
};

type ReconnectReason =
  "provider_revoked" | "credential_missing" | "scopes_changed";

type ConnectionOwner = {
  accountId: string;
  accountEmail: string;
  connectedByUserId: string;
  connectedAt: string;
  /** Absent on a connection stored before accounts had owners. */
  ownerSaleId?: number;
};

type ConnectedRecord = ConnectionOwner & {
  status: "connected";
  providerSubject: string;
  credentialRef: string;
  scopes: readonly string[];
};

export type GoogleConnectionRecord =
  | ConnectedRecord
  | (ConnectionOwner & {
      status: "reconnect_needed";
      providerSubject: string;
      reconnectReason: ReconnectReason;
    })
  | (ConnectionOwner & { status: "disconnected"; disconnectedAt: string });

type RestrictedRecords = {
  state: PendingConsentState;
  connection: GoogleConnectionRecord;
  credential: GoogleGrant;
};

export type RestrictedKind = keyof RestrictedRecords;

export type GoogleConsentTransaction = {
  get<K extends RestrictedKind>(
    kind: K,
    key: string,
  ): Promise<RestrictedRecords[K] | null>;
  list<K extends RestrictedKind>(
    kind: K,
  ): Promise<{ key: string; value: RestrictedRecords[K] }[]>;
  put<K extends RestrictedKind>(
    kind: K,
    key: string,
    value: RestrictedRecords[K],
  ): Promise<void>;
  delete(kind: RestrictedKind, key: string): Promise<void>;
  /** The lower-case addresses of an active member, or none. */
  ownedAddresses(saleId: number): Promise<string[]>;
  ownerNames(saleIds: readonly number[]): Promise<Map<number, string>>;
};

/** Transactions must be atomic and serialized against each other. */
export type GoogleConsentStore = {
  transact<T>(work: (tx: GoogleConsentTransaction) => Promise<T>): Promise<T>;
};

type StoreDeps = {
  store: GoogleConsentStore;
  provider: GoogleOAuthProvider;
  now: () => Date;
};

export type GoogleConsentDeps = StoreDeps & { config: GoogleConnectConfig };

export type GoogleConnectionSummary = {
  accountId: string;
  accountEmail: string;
  status: GoogleConnectionRecord["status"] | "not_connected";
  scopes: readonly string[];
  connectedAt: string | null;
  disconnectedAt: string | null;
  reconnectReason: ReconnectReason | null;
};

export type ListedGoogleConnection = GoogleConnectionSummary & {
  isDesignated: boolean;
  isOwn: boolean;
  ownerName: string | null;
};

const toHex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

const sha256Hex = async (value: string) =>
  toHex(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
    ),
  );

export const toAccountId = (accountEmail: string): Promise<string> =>
  sha256Hex(accountEmail);

export const parseAccountEmail = (raw: string): string | null => {
  const email = raw.trim().toLowerCase();
  return EMAIL_PATTERN.test(email) ? email : null;
};

const requireAccountEmail = (raw: string): string => {
  const email = parseAccountEmail(raw);
  if (!email) throw new GoogleConsentError("invalid_input");
  return email;
};

export const isAllowedDomain = (
  accountEmail: string,
  { allowedDomains }: GoogleConnectConfig,
): boolean => allowedDomains.includes(accountEmail.split("@")[1]);

const requireHuman = (principal: Principal): HumanPrincipal => {
  if (principal.kind !== "human") {
    throw new GoogleConsentError("approval_forbidden");
  }
  return principal;
};

const isOwnAddress = async (
  tx: GoogleConsentTransaction,
  saleId: number,
  accountEmail: string,
  config: GoogleConnectConfig,
) =>
  isAllowedDomain(accountEmail, config) &&
  (await tx.ownedAddresses(saleId)).includes(accountEmail);

const requireEligible = async (
  tx: GoogleConsentTransaction,
  person: HumanPrincipal,
  accountEmail: string,
  config: GoogleConnectConfig,
) => {
  const isDesignated = config.designatedAccounts.includes(accountEmail);
  if (isDesignated && person.permissions.approve) return;
  if (await isOwnAddress(tx, person.saleId, accountEmail, config)) return;
  throw new GoogleConsentError(
    isDesignated ? "approval_forbidden" : "account_not_designated",
  );
};

const requireOwnAccount = async (
  tx: GoogleConsentTransaction,
  person: HumanPrincipal,
  accountEmail: string,
  config: GoogleConnectConfig,
) => {
  await requireEligible(tx, person, accountEmail, config);
  const current = await tx.get("connection", await toAccountId(accountEmail));
  if (
    current &&
    current.status !== "disconnected" &&
    current.ownerSaleId !== undefined &&
    current.ownerSaleId !== person.saleId
  ) {
    throw new GoogleConsentError("account_owned_elsewhere");
  }
};

const hasOnlyReadScopes = (scopes: readonly string[]) =>
  scopes.every((scope) =>
    (GOOGLE_READ_SCOPES as readonly string[]).includes(scope),
  );

const hasAllReadScopes = (scopes: readonly string[]) =>
  GOOGLE_READ_SCOPES.every((scope) => scopes.includes(scope));

const callProviderRedacted = async <T extends { ok: true }>(
  call: () => Promise<T | ProviderFailure>,
): Promise<T | ProviderFailure> => {
  try {
    return await call();
  } catch {
    return { ok: false, reason: "provider_error" };
  }
};

const toOwner = (connection: GoogleConnectionRecord): ConnectionOwner => ({
  accountId: connection.accountId,
  accountEmail: connection.accountEmail,
  connectedByUserId: connection.connectedByUserId,
  connectedAt: connection.connectedAt,
  ownerSaleId: connection.ownerSaleId,
});

export const toClientConnection = (
  connection: GoogleConnectionRecord,
): GoogleConnectionSummary => ({
  accountId: connection.accountId,
  accountEmail: connection.accountEmail,
  status: connection.status,
  scopes: connection.status === "connected" ? connection.scopes : [],
  connectedAt: connection.connectedAt,
  disconnectedAt:
    connection.status === "disconnected" ? connection.disconnectedAt : null,
  reconnectReason:
    connection.status === "reconnect_needed"
      ? connection.reconnectReason
      : null,
});

const deleteStates = async (
  tx: GoogleConsentTransaction,
  shouldDelete: (state: PendingConsentState) => boolean,
) => {
  for (const { key, value } of await tx.list("state")) {
    if (shouldDelete(value)) await tx.delete("state", key);
  }
};

export const startConnection = async (
  principal: Principal,
  input: { accountEmail: string; redirectUri: string },
  { config, store, now }: GoogleConsentDeps,
): Promise<{ authorizationUrl: string; expiresAt: string }> => {
  const person = requireHuman(principal);
  const accountEmail = requireAccountEmail(input.accountEmail);
  if (!config.allowedRedirectUris.includes(input.redirectUri)) {
    throw new GoogleConsentError("redirect_uri_not_allowed");
  }

  const state = toHex(crypto.getRandomValues(new Uint8Array(STATE_BYTES)));
  const stateHash = await sha256Hex(state);
  const startedAt = now().getTime();
  const expiresAt = new Date(startedAt + STATE_TTL_MS).toISOString();
  await store.transact(async (tx) => {
    await requireOwnAccount(tx, person, accountEmail, config);
    await deleteStates(
      tx,
      (pending) => Date.parse(pending.expiresAt) <= startedAt,
    );
    await tx.put("state", stateHash, {
      accountEmail,
      initiatedByUserId: person.userId,
      redirectUri: input.redirectUri,
      expiresAt,
      isConsumed: false,
    });
  });

  const url = new URL(config.authorizationEndpoint);
  url.search = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: input.redirectUri,
    response_type: "code",
    scope: GOOGLE_READ_SCOPES.join(" "),
    state,
    login_hint: accountEmail,
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "false",
  }).toString();
  return { authorizationUrl: url.toString(), expiresAt };
};

const consumeState = async (
  stateHash: string,
  userId: string,
  { store, now }: StoreDeps,
): Promise<PendingConsentState> => {
  const pending = await store.transact(async (tx) => {
    const found = await tx.get("state", stateHash);
    if (found && !found.isConsumed) {
      await tx.put("state", stateHash, { ...found, isConsumed: true });
    }
    return found;
  });
  if (!pending) throw new GoogleConsentError("invalid_state");
  if (pending.isConsumed) throw new GoogleConsentError("state_replayed");
  if (Date.parse(pending.expiresAt) <= now().getTime()) {
    throw new GoogleConsentError("state_expired");
  }
  if (pending.initiatedByUserId !== userId) {
    throw new GoogleConsentError("state_actor_mismatch");
  }
  return pending;
};

const assertExpectedExchange = (
  { identity, scopes }: GoogleExchange,
  expectedEmail: string,
  config: GoogleConsentConfig,
) => {
  if (identity.emailVerified !== true || !identity.subject) {
    throw new GoogleConsentError("unverified_identity");
  }
  const consentedEmail = requireAccountEmail(identity.email);
  if (consentedEmail !== expectedEmail) {
    throw new GoogleConsentError(
      config.designatedAccounts.includes(consentedEmail)
        ? "account_mismatch"
        : "account_not_designated",
    );
  }
  if (!hasOnlyReadScopes(scopes)) {
    throw new GoogleConsentError("scope_excessive");
  }
  if (!hasAllReadScopes(scopes)) {
    throw new GoogleConsentError("scope_insufficient");
  }
};

const bindConnection = async (
  exchange: GoogleExchange,
  person: HumanPrincipal,
  accountEmail: string,
  stateHash: string,
  { config, store, now }: GoogleConsentDeps,
): Promise<ConnectedRecord> => {
  const connection: ConnectedRecord = {
    accountId: await toAccountId(accountEmail),
    accountEmail,
    connectedByUserId: person.userId,
    connectedAt: now().toISOString(),
    ownerSaleId: person.saleId,
    status: "connected",
    providerSubject: exchange.identity.subject,
    credentialRef: crypto.randomUUID(),
    scopes: GOOGLE_READ_SCOPES,
  };
  await store.transact(async (tx) => {
    // A disconnect during the code exchange deletes the consumed state.
    if (!(await tx.get("state", stateHash))) {
      throw new GoogleConsentError("invalid_state");
    }
    await requireOwnAccount(tx, person, accountEmail, config);
    for (const { value: bound } of await tx.list("connection")) {
      if (bound.status === "disconnected") continue;
      const isSameAccount = bound.accountId === connection.accountId;
      const isSameSubject =
        bound.providerSubject === connection.providerSubject;
      if (isSameAccount && !isSameSubject) {
        throw new GoogleConsentError("account_binding_conflict");
      }
      if (!isSameAccount && isSameSubject) {
        throw new GoogleConsentError("subject_already_bound");
      }
      if (isSameAccount && bound.status === "connected") {
        await tx.delete("credential", bound.credentialRef);
      }
    }
    await tx.put("credential", connection.credentialRef, exchange.grant);
    await tx.put("connection", connection.accountId, connection);
  });
  return connection;
};

export const completeConnection = async (
  principal: Principal,
  input: { state: string; code: string },
  deps: GoogleConsentDeps,
): Promise<GoogleConnectionSummary> => {
  const { config, store, provider } = deps;
  const person = requireHuman(principal);
  const stateHash = await sha256Hex(input.state);
  const pending = await consumeState(stateHash, person.userId, deps);
  const { accountEmail } = pending;
  await store.transact((tx) =>
    requireOwnAccount(tx, person, accountEmail, config),
  );

  const exchange = await callProviderRedacted(() =>
    provider.exchangeCode({
      code: input.code,
      redirectUri: pending.redirectUri,
    }),
  );
  if (!exchange.ok) throw new GoogleConsentError("provider_error");

  try {
    assertExpectedExchange(exchange, accountEmail, config);
    return toClientConnection(
      await bindConnection(exchange, person, accountEmail, stateHash, deps),
    );
  } catch (error) {
    await callProviderRedacted(() => provider.revokeGrant(exchange.grant));
    throw error;
  }
};

const markReconnectNeeded = async (
  tx: GoogleConsentTransaction,
  connection: ConnectedRecord,
  reconnectReason: ReconnectReason,
) => {
  await tx.delete("credential", connection.credentialRef);
  await tx.put("connection", connection.accountId, {
    ...toOwner(connection),
    status: "reconnect_needed",
    providerSubject: connection.providerSubject,
    reconnectReason,
  });
};

const requireReadable = async (
  tx: GoogleConsentTransaction,
  accountEmail: string,
  ownerSaleId: number | undefined,
  config: GoogleConnectConfig,
) => {
  if (config.designatedAccounts.includes(accountEmail)) return;
  if (
    ownerSaleId === undefined ||
    !(await isOwnAddress(tx, ownerSaleId, accountEmail, config))
  ) {
    throw new GoogleConsentError("account_not_designated");
  }
};

const openGrant = async (
  accountEmail: string,
  accountId: string,
  { config, store }: GoogleConsentDeps,
): Promise<{ connection: ConnectedRecord; grant: GoogleGrant }> => {
  const opened = await store.transact(async (tx) => {
    const connection = await tx.get("connection", accountId);
    await requireReadable(tx, accountEmail, connection?.ownerSaleId, config);
    if (!connection) throw new GoogleConsentError("connection_missing");
    if (connection.status === "disconnected") {
      throw new GoogleConsentError("connection_disconnected");
    }
    if (connection.status === "reconnect_needed") return null;

    const { scopes, credentialRef } = connection;
    if (!hasOnlyReadScopes(scopes) || !hasAllReadScopes(scopes)) {
      await markReconnectNeeded(tx, connection, "scopes_changed");
      return null;
    }
    const grant = await tx.get("credential", credentialRef);
    if (!grant) {
      await markReconnectNeeded(tx, connection, "credential_missing");
      return null;
    }
    return { connection, grant };
  });
  if (!opened) throw new GoogleConsentError("reconnect_required");
  return opened;
};

/**
 * `data` is raw mailbox or calendar content for server-side callers. It must
 * never reach a client response or a log.
 */
export const executeGoogleRead = async (
  rawAccountEmail: string,
  deps: GoogleConsentDeps,
): Promise<{ connection: GoogleConnectionSummary; data: unknown }> => {
  const { store, provider } = deps;
  const accountEmail = requireAccountEmail(rawAccountEmail);
  const accountId = await toAccountId(accountEmail);
  const { connection, grant } = await openGrant(accountEmail, accountId, deps);

  const result = await callProviderRedacted(() =>
    provider.readWithGrant({ accountEmail, grant }),
  );
  if (result.ok) {
    return { connection: toClientConnection(connection), data: result.data };
  }
  if (result.reason !== "revoked") {
    throw new GoogleConsentError("provider_error");
  }
  await store.transact(async (tx) => {
    const current = await tx.get("connection", accountId);
    if (
      current?.status === "connected" &&
      current.credentialRef === connection.credentialRef
    ) {
      await markReconnectNeeded(tx, current, "provider_revoked");
    }
  });
  throw new GoogleConsentError("reconnect_required");
};

export const verifyRead = async (
  principal: Principal,
  rawAccountEmail: string,
  deps: GoogleConsentDeps,
): Promise<GoogleConnectionSummary> => {
  const person = requireHuman(principal);
  const accountEmail = requireAccountEmail(rawAccountEmail);
  await deps.store.transact((tx) =>
    requireOwnAccount(tx, person, accountEmail, deps.config),
  );
  const { connection } = await executeGoogleRead(accountEmail, deps);
  return connection;
};

export const disconnectConnection = async (
  principal: Principal,
  rawAccountEmail: string,
  { store, provider, now }: StoreDeps,
): Promise<{
  connection: GoogleConnectionSummary;
  providerRevocation: "confirmed" | "unconfirmed" | "no_grant";
}> => {
  const person = requireHuman(principal);
  const accountEmail = requireAccountEmail(rawAccountEmail);
  const accountId = await toAccountId(accountEmail);

  const { connection, grant } = await store.transact(async (tx) => {
    const current = await tx.get("connection", accountId);
    if (!current) throw new GoogleConsentError("connection_missing");
    if (
      current.ownerSaleId !== person.saleId &&
      !person.permissions.approve &&
      !person.administrator
    ) {
      throw new GoogleConsentError("approval_forbidden");
    }
    await deleteStates(tx, (pending) => pending.accountEmail === accountEmail);
    if (current.status === "disconnected") {
      return { connection: current, grant: null };
    }
    const disconnected: GoogleConnectionRecord = {
      ...toOwner(current),
      status: "disconnected",
      disconnectedAt: now().toISOString(),
    };
    await tx.put("connection", accountId, disconnected);
    if (current.status !== "connected") {
      return { connection: disconnected, grant: null };
    }
    const stored = await tx.get("credential", current.credentialRef);
    await tx.delete("credential", current.credentialRef);
    return { connection: disconnected, grant: stored };
  });

  const summary = toClientConnection(connection);
  if (!grant) return { connection: summary, providerRevocation: "no_grant" };
  const { ok } = await callProviderRedacted(() => provider.revokeGrant(grant));
  return {
    connection: summary,
    providerRevocation: ok ? "confirmed" : "unconfirmed",
  };
};

const withoutPrivateFields = (
  summary: GoogleConnectionSummary,
): GoogleConnectionSummary => ({
  ...summary,
  connectedAt: null,
  disconnectedAt: null,
  reconnectReason: null,
});

export const listConnections = async (
  principal: Principal,
  { config, store }: GoogleConsentDeps,
): Promise<ListedGoogleConnection[]> => {
  if (principal.kind !== "human") {
    throw new GoogleConsentError("human_required");
  }
  const { records, names } = await store.transact(async (tx) => {
    const records = (await tx.list("connection")).map(({ value }) => value);
    const ownerIds = records.flatMap(({ ownerSaleId }) => ownerSaleId ?? []);
    return { records, names: await tx.ownerNames(ownerIds) };
  });
  const stored = records.map((record) => {
    const { accountEmail, ownerSaleId } = record;
    const summary = toClientConnection(record);
    const isOwn = ownerSaleId === principal.saleId;
    return {
      ...(isOwn ? summary : withoutPrivateFields(summary)),
      isDesignated: config.designatedAccounts.includes(accountEmail),
      isOwn,
      ownerName:
        ownerSaleId === undefined ? null : (names.get(ownerSaleId) ?? null),
    };
  });
  const unconnected = await Promise.all(
    config.designatedAccounts
      .filter((email) => !stored.some((item) => item.accountEmail === email))
      .map(async (accountEmail) => ({
        accountId: await toAccountId(accountEmail),
        accountEmail,
        status: "not_connected" as const,
        scopes: [],
        connectedAt: null,
        disconnectedAt: null,
        reconnectReason: null,
        isDesignated: true,
        isOwn: false,
        ownerName: null,
      })),
  );
  return [...stored, ...unconnected];
};
