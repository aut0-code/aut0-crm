import {
  createHash,
  createPublicKey,
  type KeyObject,
  verify,
} from "node:crypto";
import { z } from "zod";
import type { RecordScope } from "./preview.ts";

const MINUTE_MS = 60_000;
const DEFAULT_MAX_AGE_MS = 30 * MINUTE_MS;
const DEFAULT_MAX_LIFETIME_MS = 60 * MINUTE_MS;

const APPROVED_BY = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:@-]{0,63}$/);
const NAME = z.string().regex(/^\S{1,255}$/);
const SHA256 = z.string().regex(/^[0-9a-f]{64}$/);
const VERSION = z.number().int().positive();

const TARGET = z.strictObject({
  environment: z.enum(["local_synthetic", "staging", "production"]),
  projectRef: NAME,
  databaseHost: NAME,
  databaseName: NAME,
});

const SCOPE: z.ZodType<RecordScope> = z.strictObject({
  source: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/),
  fixtureRunId: z
    .string()
    .regex(/^[a-z0-9][a-z0-9._-]{2,63}$/)
    .nullable(),
});

const BINDING = z.strictObject({
  target: TARGET,
  scope: SCOPE,
  releaseRevision: z.string().regex(/^[0-9a-f]{40}$/),
  backupId: NAME,
  backupDigest: SHA256,
  sourceInputDigest: SHA256,
  transformedInputDigest: SHA256,
  mappingVersion: VERSION,
  canonicalMappingVersion: VERSION,
  decisionDigest: SHA256,
  previewDigest: SHA256,
});

const ARTIFACT = z.strictObject({
  version: z.literal(1),
  approvalId: z.uuid(),
  nonce: z.string().regex(/^[0-9a-f]{32,128}$/),
  approverId: APPROVED_BY,
  decision: z.literal("approved"),
  issuedAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  binding: BINDING,
  bindingDigest: SHA256,
  signature: z.strictObject({ keyId: NAME, value: z.base64() }),
});

/** The one database that an approval allows an import to write to. */
export type OperatorTarget = z.infer<typeof TARGET>;

/** Everything the owner reviewed. The import must present the same values when it runs. */
export type OwnerApprovalBinding = z.infer<typeof BINDING>;

/** The owner's signed decision. It carries no role, because only the trusted source can vouch for one. */
export type OwnerApprovalArtifact = z.infer<typeof ARTIFACT>;

type BindingField =
  | `target.${keyof OperatorTarget}`
  | `scope.${keyof RecordScope}`
  | Exclude<keyof OwnerApprovalBinding, "target" | "scope">;

type ApprovalErrorCode =
  | "decision_source_unavailable"
  | "invalid_key_registry"
  | "invalid_operator"
  | "invalid_approval"
  | "binding_digest_mismatch"
  | "unknown_signer"
  | "signature_invalid"
  | "approver_mismatch"
  | "approver_not_human"
  | "approver_not_owner"
  | "self_approval"
  | "approval_not_yet_valid"
  | "approval_expired"
  | "approval_stale"
  | "binding_mismatch"
  | "approval_replayed";

/** `names` holds field or capability names, never values. */
export class OperatorApprovalError extends Error {
  readonly code: ApprovalErrorCode;
  readonly names: readonly string[];

  constructor(code: ApprovalErrorCode, names: readonly string[] = []) {
    const list = names.length > 0 ? ` (${names.join(", ")})` : "";
    super(`The owner approval was refused: ${code}${list}`);
    this.name = "OperatorApprovalError";
    this.code = code;
    this.names = names;
  }
}

const readBindingFields = (binding: OwnerApprovalBinding) =>
  Object.entries({
    "target.environment": binding.target.environment,
    "target.projectRef": binding.target.projectRef,
    "target.databaseHost": binding.target.databaseHost,
    "target.databaseName": binding.target.databaseName,
    "scope.source": binding.scope.source,
    "scope.fixtureRunId": binding.scope.fixtureRunId,
    releaseRevision: binding.releaseRevision,
    backupId: binding.backupId,
    backupDigest: binding.backupDigest,
    sourceInputDigest: binding.sourceInputDigest,
    transformedInputDigest: binding.transformedInputDigest,
    mappingVersion: binding.mappingVersion,
    canonicalMappingVersion: binding.canonicalMappingVersion,
    decisionDigest: binding.decisionDigest,
    previewDigest: binding.previewDigest,
  } satisfies Record<BindingField, string | number | null>);

export const computeBindingDigest = (binding: OwnerApprovalBinding): string =>
  createHash("sha256")
    .update("aut0-owner-approval-v1\n")
    .update(JSON.stringify(readBindingFields(binding)))
    .digest("hex");

/** The exact bytes the owner signs. The binding is covered through its digest. */
export const serializeSignedApproval = (
  approval: Omit<OwnerApprovalArtifact, "binding" | "signature">,
): Buffer =>
  Buffer.from(
    `aut0-owner-approval-signature-v1\n${JSON.stringify([
      approval.version,
      approval.approvalId,
      approval.nonce,
      approval.approverId,
      approval.decision,
      approval.issuedAt,
      approval.expiresAt,
      approval.bindingDigest,
    ])}`,
  );

export type TrustedPrincipal = {
  approverId: string;
  actorType: "human" | "agent" | "service";
  role: "owner" | "member";
};

/** `verify` throws unless the approval is authentic, and returns who signed it. */
export type TrustedDecisionSource =
  | {
      available: true;
      verify: (artifact: OwnerApprovalArtifact) => TrustedPrincipal;
    }
  | { available: false; missingCapability: string };

export const UNAVAILABLE_DECISION_SOURCE: TrustedDecisionSource = {
  available: false,
  missingCapability: "trusted_owner_decision_source",
};

type RegisteredKey = {
  publicKey: KeyObject | string;
  principal: TrustedPrincipal;
};

const parsePublicKey = (pem: string) => {
  // createPublicKey would silently derive the public half of a private key.
  if (pem.includes("PRIVATE KEY")) return null;
  try {
    return createPublicKey(pem);
  } catch {
    return null;
  }
};

const readPublicKey = (input: KeyObject | string) => {
  const key = typeof input === "string" ? parsePublicKey(input) : input;
  if (key?.type !== "public" || key.asymmetricKeyType !== "ed25519") {
    throw new OperatorApprovalError("invalid_key_registry", ["publicKey"]);
  }
  return key;
};

/** Holds public keys only, so whoever runs the import cannot sign an approval with it. */
export const createSignedDecisionSource = (
  keys: Readonly<Record<string, RegisteredKey>>,
): TrustedDecisionSource => {
  const registry = new Map(
    Object.entries(keys).map(([keyId, { publicKey, principal }]) => [
      keyId,
      { publicKey: readPublicKey(publicKey), principal: { ...principal } },
    ]),
  );
  if (registry.size === 0) return UNAVAILABLE_DECISION_SOURCE;
  return {
    available: true,
    verify: (artifact) => {
      const signer = registry.get(artifact.signature.keyId);
      if (!signer) throw new OperatorApprovalError("unknown_signer");
      const isAuthentic = verify(
        null,
        serializeSignedApproval(artifact),
        signer.publicKey,
        Buffer.from(artifact.signature.value, "base64"),
      );
      if (!isAuthentic) throw new OperatorApprovalError("signature_invalid");
      return signer.principal;
    },
  };
};

/** `consume` atomically marks the approval as used and returns false if it already was. */
export type ConsumedApprovalStore = {
  consume: (approvalId: string) => boolean;
};

/** Forgets every approval when the process ends, so it only suits isolated runs. */
export const createMemoryConsumedApprovalStore = (): ConsumedApprovalStore => {
  const used = new Set<string>();
  return {
    consume: (approvalId) => {
      if (used.has(approvalId)) return false;
      used.add(approvalId);
      return true;
    },
  };
};

const parseArtifact = (input: unknown) => {
  const { success, data, error } = ARTIFACT.safeParse(input);
  if (!success) {
    const paths = error.issues.map(({ path }) => path.join("."));
    const names = [...new Set(paths)].filter((name) => name !== "");
    throw new OperatorApprovalError("invalid_approval", names);
  }
  if (data.bindingDigest !== computeBindingDigest(data.binding)) {
    throw new OperatorApprovalError("binding_digest_mismatch");
  }
  return data;
};

const assertOwner = (
  principal: TrustedPrincipal,
  approverId: string,
  operatorId: string,
) => {
  if (principal.approverId !== approverId) {
    throw new OperatorApprovalError("approver_mismatch");
  }
  if (principal.actorType !== "human") {
    throw new OperatorApprovalError("approver_not_human");
  }
  if (principal.role !== "owner") {
    throw new OperatorApprovalError("approver_not_owner");
  }
  if (approverId.toLowerCase() === operatorId.toLowerCase()) {
    throw new OperatorApprovalError("self_approval");
  }
};

type Freshness = { now: Date; maxAgeMs: number; maxLifetimeMs: number };

/** Each check states what must hold, so an invalid clock or limit (NaN) is refused. */
const assertFresh = (
  artifact: OwnerApprovalArtifact,
  { now, maxAgeMs, maxLifetimeMs }: Freshness,
) => {
  const issuedAt = Date.parse(artifact.issuedAt);
  const expiresAt = Date.parse(artifact.expiresAt);
  const time = now.getTime();
  if (!(issuedAt <= time)) {
    throw new OperatorApprovalError("approval_not_yet_valid");
  }
  if (!(time < expiresAt)) throw new OperatorApprovalError("approval_expired");
  if (!(time - issuedAt <= maxAgeMs && expiresAt - issuedAt <= maxLifetimeMs)) {
    throw new OperatorApprovalError("approval_stale");
  }
};

const assertSameBinding = (
  approved: OwnerApprovalBinding,
  expected: OwnerApprovalBinding,
) => {
  const actual = new Map<string, unknown>(readBindingFields(expected));
  const changed = readBindingFields(approved).flatMap(([name, value]) =>
    actual.get(name) === value ? [] : [name],
  );
  if (changed.length > 0) {
    throw new OperatorApprovalError("binding_mismatch", changed);
  }
};

/**
 * Throws unless a registered human owner, who is not the operator, signed a fresh approval of exactly `expected`.
 * Read `expected` from the execution, never from the approval. Success uses the approval up, so call this
 * right before the import. It authorizes nothing by itself.
 */
export const verifyOwnerApproval = ({
  artifact: input,
  expected,
  operatorId,
  source = UNAVAILABLE_DECISION_SOURCE,
  consumed,
  now,
  maxAgeMs = DEFAULT_MAX_AGE_MS,
  maxLifetimeMs = DEFAULT_MAX_LIFETIME_MS,
}: {
  artifact: unknown;
  expected: OwnerApprovalBinding;
  operatorId: string;
  source?: TrustedDecisionSource;
  consumed: ConsumedApprovalStore;
  now: Date;
  maxAgeMs?: number;
  maxLifetimeMs?: number;
}): { approvalId: string; approverId: string; bindingDigest: string } => {
  if (!source.available) {
    throw new OperatorApprovalError("decision_source_unavailable", [
      source.missingCapability,
    ]);
  }
  if (!APPROVED_BY.safeParse(operatorId).success) {
    throw new OperatorApprovalError("invalid_operator", ["operatorId"]);
  }
  const artifact = parseArtifact(input);
  const { approvalId, approverId, bindingDigest } = artifact;
  assertOwner(source.verify(artifact), approverId, operatorId);
  assertFresh(artifact, { now, maxAgeMs, maxLifetimeMs });
  assertSameBinding(artifact.binding, expected);
  if (consumed.consume(approvalId) !== true) {
    throw new OperatorApprovalError("approval_replayed");
  }
  return { approvalId, approverId, bindingDigest };
};
