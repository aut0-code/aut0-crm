import {
  DEFAULT_CAPABILITIES,
  GOOGLE_CAPABILITIES,
  isCapabilityScope,
  parseCapabilityScopes,
  REQUESTED_IDENTITY_SCOPES,
  type GoogleCapability,
} from "./googleCapabilities.ts";
import type { HumanPrincipal, Principal } from "./principal.ts";

export * from "./googleCapabilities.ts";

const STATE_TTL_MS = 10 * 60 * 1000;
const STATE_BYTES = 32;
const CODE_VERIFIER_BYTES = 32;
const MAX_READ_ATTEMPTS = 2;
const REFRESH_BUFFER_MS = 5 * 60 * 1000;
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
  offline_access_missing: [403, "Google did not grant lasting access"],
  capability_missing: [403, "This Google account did not allow this access"],
  connection_missing: [404, "This Google account is not connected"],
  connection_disconnected: [409, "This Google account is disconnected"],
  reconnect_required: [409, "Reconnect this Google account"],
  provider_error: [502, "Google could not complete the request"],
  provider_unavailable: [
    503,
    "Google is temporarily unavailable. Try again later",
  ],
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

type GoogleRefresh = { ok: true; grant: GoogleGrant };

type ScopedToken = {
  ok: true;
  accessToken: string;
  expiresAt: string;
  scopes: readonly string[];
};

export type GoogleOAuthProvider = {
  exchangeCode(input: {
    code: string;
    redirectUri: string;
    codeVerifier: string;
  }): Promise<GoogleExchange | ProviderFailure>;
  refreshGrant(grant: GoogleGrant): Promise<GoogleRefresh | ProviderFailure>;
  revokeGrant(grant: GoogleGrant): Promise<{ ok: true } | ProviderFailure>;
  readWithGrant(input: {
    accountEmail: string;
    grant: GoogleGrant;
  }): Promise<{ ok: true; data: unknown } | ProviderFailure>;
  /** `scopes` is what Google granted, which can differ from `scope`. */
  mintScopedAccessToken(
    grant: GoogleGrant,
    scope: string,
  ): Promise<ScopedToken | ProviderFailure>;
};

type PendingConsentState = {
  accountEmail: string;
  initiatedByUserId: string;
  redirectUri: string;
  codeVerifier: string;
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

type RefreshFailure = { id: string; failedAt: string };

type RestrictedRecords = {
  state: PendingConsentState;
  connection: GoogleConnectionRecord;
  credential: GoogleGrant;
  /** The last temporary failure of an account, for the calls that waited for it. */
  refresh_failure: RefreshFailure;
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

type GrantReader = Pick<GoogleConsentTransaction, "get" | "ownedAddresses">;

export type GoogleRefreshTransaction = {
  read: GrantReader;
  withConsentLock<R>(
    work: (tx: GoogleConsentTransaction) => Promise<R>,
  ): Promise<R>;
};

export type GoogleConsentStore = {
  /** Transactions must be atomic and serialized against each other. */
  transact<T>(work: (tx: GoogleConsentTransaction) => Promise<T>): Promise<T>;
  /**
   * One atomic transaction that only excludes other refreshes of the same account,
   * until `withConsentLock` also serializes it against `transact`.
   */
  refreshUnderLock<T>(
    accountId: string,
    work: (tx: GoogleRefreshTransaction) => Promise<T>,
  ): Promise<T>;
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

const toBase64Url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");

const sha256 = async (value: string) =>
  new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
  );

const sha256Hex = async (value: string) => toHex(await sha256(value));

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
  tx: Pick<GrantReader, "ownedAddresses">,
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

const findConnected = async (
  tx: GoogleConsentTransaction,
  accountId: string,
): Promise<{
  connection: ConnectedRecord;
  grant: GoogleGrant | null;
} | null> => {
  const connection = await tx.get("connection", accountId);
  if (connection?.status !== "connected") return null;
  return {
    connection,
    grant: await tx.get("credential", connection.credentialRef),
  };
};

export const readGrantedScopes = async (
  store: GoogleConsentStore,
  accountEmail: string,
): Promise<readonly string[]> => {
  const accountId = await toAccountId(accountEmail);
  const connected = await store.transact((tx) => findConnected(tx, accountId));
  return connected?.connection.scopes ?? [];
};

export const startConnection = async (
  principal: Principal,
  input: {
    accountEmail: string;
    redirectUri: string;
    capabilities?: readonly GoogleCapability[];
  },
  { config, store, now }: GoogleConsentDeps,
): Promise<{ authorizationUrl: string; expiresAt: string }> => {
  const person = requireHuman(principal);
  const accountEmail = requireAccountEmail(input.accountEmail);
  if (!config.allowedRedirectUris.includes(input.redirectUri)) {
    throw new GoogleConsentError("redirect_uri_not_allowed");
  }

  const state = toHex(crypto.getRandomValues(new Uint8Array(STATE_BYTES)));
  const stateHash = await sha256Hex(state);
  const codeVerifier = toBase64Url(
    crypto.getRandomValues(new Uint8Array(CODE_VERIFIER_BYTES)),
  );
  const accountId = await toAccountId(accountEmail);
  const startedAt = now().getTime();
  const expiresAt = new Date(startedAt + STATE_TTL_MS).toISOString();
  const hasRefreshToken = await store.transact(async (tx) => {
    await requireOwnAccount(tx, person, accountEmail, config);
    await deleteStates(
      tx,
      (pending) => Date.parse(pending.expiresAt) <= startedAt,
    );
    await tx.put("state", stateHash, {
      accountEmail,
      initiatedByUserId: person.userId,
      redirectUri: input.redirectUri,
      codeVerifier,
      expiresAt,
      isConsumed: false,
    });
    return Boolean((await findConnected(tx, accountId))?.grant?.refreshToken);
  });

  const capabilities = input.capabilities ?? DEFAULT_CAPABILITIES;
  const url = new URL(config.authorizationEndpoint);
  url.search = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: input.redirectUri,
    response_type: "code",
    scope: [
      ...REQUESTED_IDENTITY_SCOPES,
      ...new Set(capabilities.map((name) => GOOGLE_CAPABILITIES[name])),
    ].join(" "),
    state,
    login_hint: accountEmail,
    access_type: "offline",
    include_granted_scopes: "true",
    code_challenge: toBase64Url(await sha256(codeVerifier)),
    code_challenge_method: "S256",
    ...(!hasRefreshToken && { prompt: "consent" }),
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

const requireExpectedScopes = (
  { identity, scopes }: GoogleExchange,
  expectedEmail: string,
  config: GoogleConsentConfig,
): string[] => {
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
  const granted = parseCapabilityScopes(scopes);
  if (!granted) throw new GoogleConsentError("scope_excessive");
  if (granted.length === 0) throw new GoogleConsentError("scope_insufficient");
  return granted;
};

const bindConnection = async (
  exchange: GoogleExchange,
  scopes: readonly string[],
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
    scopes,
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
    }
    const earlier = await findConnected(tx, connection.accountId);
    if (earlier?.connection.scopes.some((scope) => !scopes.includes(scope))) {
      throw new GoogleConsentError("scope_insufficient");
    }
    const refreshToken =
      exchange.grant.refreshToken || earlier?.grant?.refreshToken;
    if (!refreshToken) throw new GoogleConsentError("offline_access_missing");
    if (earlier) {
      await tx.delete("credential", earlier.connection.credentialRef);
    }
    await tx.put("credential", connection.credentialRef, {
      ...exchange.grant,
      refreshToken,
    });
    await tx.put("connection", connection.accountId, connection);
  });
  return connection;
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

/**
 * Google revokes every grant a person gave this app, not one token. A refused
 * callback for the requested account must not end the access this person already
 * has. Consent from another account is always revoked, so a connection of that
 * account then needs a new consent.
 */
const revokeRefusedGrant = async (
  { identity, grant }: GoogleExchange,
  { saleId }: HumanPrincipal,
  requestedEmail: string,
  { store, provider }: StoreDeps,
) => {
  const earlier = await store
    .transact(async (tx) =>
      (await tx.list("connection")).flatMap(({ value }) =>
        value.status === "connected" &&
        value.providerSubject === identity.subject
          ? [value]
          : [],
      ),
    )
    .catch(() => null);
  const isAnotherAccount = parseAccountEmail(identity.email) !== requestedEmail;
  const mayHaveEarlierAccess =
    !earlier ||
    earlier.some(({ ownerSaleId }) => (ownerSaleId ?? saleId) === saleId);
  if (mayHaveEarlierAccess && !isAnotherAccount) return;

  const { ok } = await callProviderRedacted(() => provider.revokeGrant(grant));
  if (!ok || !isAnotherAccount || !earlier?.length) return;
  await store
    .transact(async (tx) => {
      for (const { accountId, credentialRef } of earlier) {
        const current = await tx.get("connection", accountId);
        if (
          current?.status === "connected" &&
          current.credentialRef === credentialRef
        ) {
          await markReconnectNeeded(tx, current, "provider_revoked");
        }
      }
    })
    // The caller reports why consent was refused. The next read finds the revocation.
    .catch(() => undefined);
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
      codeVerifier: pending.codeVerifier,
    }),
  );
  if (!exchange.ok) throw new GoogleConsentError("provider_error");

  try {
    const scopes = requireExpectedScopes(exchange, accountEmail, config);
    return toClientConnection(
      await bindConnection(
        exchange,
        scopes,
        person,
        accountEmail,
        stateHash,
        deps,
      ),
    );
  } catch (error) {
    await revokeRefusedGrant(exchange, person, accountEmail, deps);
    throw error;
  }
};

export const isReadableAccount = async (
  tx: Pick<GrantReader, "ownedAddresses">,
  accountEmail: string,
  ownerSaleId: number | undefined,
  config: GoogleConnectConfig,
): Promise<boolean> =>
  config.designatedAccounts.includes(accountEmail) ||
  (ownerSaleId !== undefined &&
    (await isOwnAddress(tx, ownerSaleId, accountEmail, config)));

type OpenedGrant = { connection: ConnectedRecord; grant: GoogleGrant };

type BrokenGrant = {
  connection: ConnectedRecord;
  reconnectReason: ReconnectReason;
};

const checkGrant = async (
  tx: GrantReader,
  accountId: string,
  capability: GoogleCapability,
  config: GoogleConnectConfig,
  revokedCredentialRef?: string,
): Promise<OpenedGrant | BrokenGrant | null> => {
  const connection = await tx.get("connection", accountId);
  if (!connection) throw new GoogleConsentError("connection_missing");
  const { accountEmail, ownerSaleId } = connection;
  if (!(await isReadableAccount(tx, accountEmail, ownerSaleId, config))) {
    throw new GoogleConsentError("account_not_designated");
  }
  if (connection.status === "disconnected") {
    throw new GoogleConsentError("connection_disconnected");
  }
  if (connection.status === "reconnect_needed") return null;

  const { scopes, credentialRef } = connection;
  if (credentialRef === revokedCredentialRef) {
    return { connection, reconnectReason: "provider_revoked" };
  }
  if (scopes.length === 0 || !scopes.every(isCapabilityScope)) {
    return { connection, reconnectReason: "scopes_changed" };
  }
  if (!scopes.includes(GOOGLE_CAPABILITIES[capability])) {
    throw new GoogleConsentError("capability_missing");
  }
  const grant = await tx.get("credential", credentialRef);
  return grant
    ? { connection, grant }
    : { connection, reconnectReason: "credential_missing" };
};

const openGrantInTx = async (
  tx: GoogleConsentTransaction,
  accountId: string,
  capability: GoogleCapability,
  config: GoogleConnectConfig,
  revokedCredentialRef?: string,
): Promise<OpenedGrant | null> => {
  const checked = await checkGrant(
    tx,
    accountId,
    capability,
    config,
    revokedCredentialRef,
  );
  if (checked && "reconnectReason" in checked) {
    await markReconnectNeeded(tx, checked.connection, checked.reconnectReason);
    return null;
  }
  return checked;
};

const openGrant = async (
  accountId: string,
  capability: GoogleCapability,
  { config, store }: GoogleConsentDeps,
  revokedCredentialRef?: string,
): Promise<OpenedGrant> => {
  const opened = await store.transact((tx) =>
    openGrantInTx(tx, accountId, capability, config, revokedCredentialRef),
  );
  if (!opened) throw new GoogleConsentError("reconnect_required");
  return opened;
};

const isFresh = ({ expiresAt }: GoogleGrant, now: Date) =>
  Date.parse(expiresAt) - now.getTime() >= REFRESH_BUFFER_MS;

type AccessOptions = { rejectedAccessToken?: string };

const resolveGrant = async (
  accountId: string,
  capability: GoogleCapability,
  { config, provider, store, now }: GoogleConsentDeps,
  arrivedAt: Date,
  { rejectedAccessToken }: AccessOptions = {},
): Promise<OpenedGrant> => {
  const isUsable = (grant: GoogleGrant) =>
    isFresh(grant, now()) && grant.accessToken !== rejectedAccessToken;
  const { opened, seenFailure } = await store.transact(async (tx) => ({
    opened: await openGrantInTx(tx, accountId, capability, config),
    seenFailure: await tx.get("refresh_failure", accountId),
  }));
  if (!opened) throw new GoogleConsentError("reconnect_required");
  if (isUsable(opened.grant)) return opened;

  // A throw rolls the transaction back, and with it a reconnect_needed mark.
  const outcome = await store.refreshUnderLock<
    OpenedGrant | GoogleConsentErrorCode
  >(accountId, async ({ read, withConsentLock }) => {
    const held = await checkGrant(read, accountId, capability, config);
    if (!held || "reconnectReason" in held) {
      // Without the consent lock, a reconnect between two reads looks broken.
      const latest = await withConsentLock((tx) =>
        openGrantInTx(tx, accountId, capability, config),
      );
      return latest ?? "reconnect_required";
    }
    if (isUsable(held.grant)) return held;

    // A call can also wait for the database connection, and then sees the failure at once.
    const failure = await read.get("refresh_failure", accountId);
    if (
      failure &&
      (failure.id !== seenFailure?.id ||
        Date.parse(failure.failedAt) > arrivedAt.getTime())
    ) {
      return "provider_unavailable";
    }

    const { credentialRef } = held.connection;
    const refreshed = await callProviderRedacted(() =>
      provider.refreshGrant(held.grant),
    );
    if (!refreshed.ok && refreshed.reason === "provider_error") {
      return withConsentLock(async (tx) => {
        if (!(await openGrantInTx(tx, accountId, capability, config))) {
          return "reconnect_required";
        }
        await tx.put("refresh_failure", accountId, {
          id: crypto.randomUUID(),
          failedAt: now().toISOString(),
        });
        return "provider_unavailable";
      });
    }
    return withConsentLock(async (tx) => {
      const latest = await openGrantInTx(
        tx,
        accountId,
        capability,
        config,
        refreshed.ok ? undefined : credentialRef,
      );
      if (!refreshed.ok || !latest) return "reconnect_required";
      if (latest.connection.credentialRef !== credentialRef) {
        // Consent without a refresh token inherited the one Google just replaced.
        if (latest.grant.refreshToken === held.grant.refreshToken) {
          await tx.put("credential", latest.connection.credentialRef, {
            ...latest.grant,
            refreshToken: refreshed.grant.refreshToken,
          });
        }
        return "reconnect_required";
      }
      await tx.put("credential", credentialRef, refreshed.grant);
      return { connection: latest.connection, grant: refreshed.grant };
    });
  });
  if (typeof outcome === "string") throw new GoogleConsentError(outcome);
  return outcome;
};

/** `accessToken` is for server-side Google calls only. */
export const getGoogleAccess = async (
  accountId: string,
  capability: GoogleCapability,
  deps: GoogleConsentDeps,
  options?: AccessOptions,
): Promise<{ connection: GoogleConnectionSummary; accessToken: string }> => {
  const { connection, grant } = await resolveGrant(
    accountId,
    capability,
    deps,
    deps.now(),
    options,
  );
  return {
    connection: toClientConnection(connection),
    accessToken: grant.accessToken,
  };
};

/**
 * `data` is raw mailbox or calendar content for server-side callers. It must
 * never reach a client response or a log.
 */
export const executeGoogleRead = async (
  rawAccountEmail: string,
  deps: GoogleConsentDeps,
  capability: GoogleCapability = "read_mail",
  arrivedAt: Date = deps.now(),
): Promise<{ connection: GoogleConnectionSummary; data: unknown }> => {
  const accountEmail = requireAccountEmail(rawAccountEmail);
  const accountId = await toAccountId(accountEmail);
  let current = await resolveGrant(accountId, capability, deps, arrivedAt);

  for (let attempt = 0; attempt < MAX_READ_ATTEMPTS; attempt++) {
    const { connection, grant } = current;
    const result = await callProviderRedacted(() =>
      deps.provider.readWithGrant({ accountEmail, grant }),
    );
    const isRevoked = !result.ok && result.reason === "revoked";
    current = await openGrant(
      accountId,
      capability,
      deps,
      isRevoked ? connection.credentialRef : undefined,
    );
    if (result.ok) {
      return {
        connection: toClientConnection(current.connection),
        data: result.data,
      };
    }
    if (!isRevoked) break;
  }
  throw new GoogleConsentError("provider_error");
};

export const verifyRead = async (
  principal: Principal,
  rawAccountEmail: string,
  deps: GoogleConsentDeps,
): Promise<GoogleConnectionSummary> => {
  const arrivedAt = deps.now();
  const person = requireHuman(principal);
  const accountEmail = requireAccountEmail(rawAccountEmail);
  await deps.store.transact((tx) =>
    requireOwnAccount(tx, person, accountEmail, deps.config),
  );
  const { connection } = await executeGoogleRead(
    accountEmail,
    deps,
    "read_mail",
    arrivedAt,
  );
  return connection;
};

const requireOwner = (
  { ownerSaleId }: ConnectedRecord,
  person: HumanPrincipal,
) => {
  if (ownerSaleId !== person.saleId) {
    throw new GoogleConsentError("account_owned_elsewhere");
  }
};

const openOwnGrant = async (
  person: HumanPrincipal,
  accountEmail: string,
  capability: GoogleCapability,
  { config, store }: GoogleConsentDeps,
  revokedCredentialRef?: string,
): Promise<OpenedGrant> => {
  const accountId = await toAccountId(accountEmail);
  const opened = await store.transact(async (tx) => {
    await requireOwnAccount(tx, person, accountEmail, config);
    const current = await openGrantInTx(
      tx,
      accountId,
      capability,
      config,
      revokedCredentialRef,
    );
    if (current) requireOwner(current.connection, person);
    return current;
  });
  if (!opened) throw new GoogleConsentError("reconnect_required");
  return opened;
};

/** `accessToken` is for server-side Google calls only. */
export const getOwnGoogleAccess = async (
  principal: Principal,
  rawAccountEmail: string,
  capability: GoogleCapability,
  deps: GoogleConsentDeps,
  options?: AccessOptions,
): Promise<{ accountId: string; accessToken: string }> => {
  const arrivedAt = deps.now();
  const person = requireHuman(principal);
  const accountEmail = requireAccountEmail(rawAccountEmail);
  const own = await openOwnGrant(person, accountEmail, capability, deps);
  const { accountId } = own.connection;
  const latest = await resolveGrant(
    accountId,
    capability,
    deps,
    arrivedAt,
    options,
  );
  requireOwner(latest.connection, person);
  return { accountId, accessToken: latest.grant.accessToken };
};

export const getOwnDriveToken = async (
  principal: Principal,
  rawAccountEmail: string,
  deps: GoogleConsentDeps,
): Promise<{ accessToken: string; expiresAt: string }> => {
  const { provider } = deps;
  const person = requireHuman(principal);
  const accountEmail = requireAccountEmail(rawAccountEmail);

  const { connection, grant } = await openOwnGrant(
    person,
    accountEmail,
    "files",
    deps,
  );
  const minted = await callProviderRedacted(() =>
    provider.mintScopedAccessToken(grant, GOOGLE_CAPABILITIES.files),
  );
  const isRevoked = !minted.ok && minted.reason === "revoked";
  // The account can be disconnected or change hands while Google answers.
  await openOwnGrant(
    person,
    accountEmail,
    "files",
    deps,
    isRevoked ? connection.credentialRef : undefined,
  );
  if (!minted.ok) throw new GoogleConsentError("provider_error");

  const { accessToken, expiresAt, scopes } = minted;
  if (scopes.length !== 1 || scopes[0] !== GOOGLE_CAPABILITIES.files) {
    throw new GoogleConsentError("scope_excessive");
  }
  return { accessToken, expiresAt };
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
    await tx.delete("refresh_failure", accountId);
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
