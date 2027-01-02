import { generateKeyPairSync, type KeyObject, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  computeBindingDigest,
  createMemoryConsumedApprovalStore,
  createSignedDecisionSource,
  OperatorApprovalError,
  type OwnerApprovalArtifact,
  type OwnerApprovalBinding,
  serializeSignedApproval,
  type TrustedPrincipal,
  UNAVAILABLE_DECISION_SOURCE,
  verifyOwnerApproval,
} from "./operatorApproval.ts";

const MINUTE = 60_000;
const NOW = new Date("2027-01-02T12:00:00.000Z");
const OPERATOR = "operator.sam";
const OWNER: TrustedPrincipal = {
  approverId: "Owner.Robin",
  actorType: "human",
  role: "owner",
};

const BINDING: OwnerApprovalBinding = {
  target: {
    environment: "local_synthetic",
    projectRef: "synthetic-project",
    databaseHost: "127.0.0.1",
    databaseName: "synthetic_crm",
  },
  scope: { source: "provider_research", fixtureRunId: "synthetic-run-1" },
  releaseRevision: "a".repeat(40),
  backupId: "synthetic-backup-1",
  backupDigest: "1".repeat(64),
  sourceInputDigest: "2".repeat(64),
  transformedInputDigest: "3".repeat(64),
  mappingVersion: 2,
  canonicalMappingVersion: 1,
  decisionDigest: "4".repeat(64),
  previewDigest: "5".repeat(64),
};

const minutesFromNow = (minutes: number) =>
  new Date(NOW.getTime() + minutes * MINUTE).toISOString();

const signWith = (
  privateKey: KeyObject,
  overrides: Partial<Omit<OwnerApprovalArtifact, "signature">> = {},
): OwnerApprovalArtifact => {
  const binding = overrides.binding ?? BINDING;
  const unsigned = {
    version: 1 as const,
    approvalId: "6f1f4f0e-6d0c-4c55-9a0e-0d6a5b1c2d3e",
    nonce: "0123456789abcdef".repeat(2),
    approverId: OWNER.approverId,
    decision: "approved" as const,
    issuedAt: minutesFromNow(-5),
    expiresAt: minutesFromNow(10),
    binding,
    bindingDigest: computeBindingDigest(binding),
    ...overrides,
  };
  const value = sign(null, serializeSignedApproval(unsigned), privateKey);
  return {
    ...unsigned,
    signature: { keyId: "owner-key-1", value: value.toString("base64") },
  };
};

const setUp = (principal: TrustedPrincipal = OWNER) => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const request = {
    expected: BINDING,
    operatorId: OPERATOR,
    source: createSignedDecisionSource({
      "owner-key-1": { publicKey, principal },
    }),
    consumed: createMemoryConsumedApprovalStore(),
    now: NOW,
  };
  return {
    publicKey,
    privateKey,
    request,
    approve: (overrides?: Parameters<typeof signWith>[1]) =>
      signWith(privateKey, overrides),
  };
};

const refusalOf = (attempt: () => unknown) => {
  try {
    attempt();
  } catch (error) {
    if (error instanceof OperatorApprovalError) return error;
    throw error;
  }
  throw new Error("Expected the approval to be refused");
};

const expectRefusal = (
  attempt: () => unknown,
  code: string,
  names: string[] = [],
) => {
  const { code: actualCode, names: actualNames } = refusalOf(attempt);
  expect({ code: actualCode, names: actualNames }).toEqual({ code, names });
};

describe("verifyOwnerApproval", () => {
  it("accepts a fresh owner-signed approval that matches the execution", () => {
    const { request, approve } = setUp();
    const artifact = approve();

    const approval = verifyOwnerApproval({ ...request, artifact });

    expect(approval).toEqual({
      approvalId: artifact.approvalId,
      approverId: "Owner.Robin",
      bindingDigest: computeBindingDigest(BINDING),
    });
  });

  it("accepts an approval that was stored as JSON and a registry of PEM keys", () => {
    const { request, approve, publicKey } = setUp();
    const pem = publicKey.export({ type: "spki", format: "pem" }).toString();
    const source = createSignedDecisionSource({
      "owner-key-1": { publicKey: pem, principal: OWNER },
    });
    const artifact: unknown = JSON.parse(JSON.stringify(approve()));

    const approval = verifyOwnerApproval({ ...request, source, artifact });

    expect(approval.approverId).toBe("Owner.Robin");
  });

  it.each([
    ["no source is configured", undefined],
    ["the source is declared unavailable", UNAVAILABLE_DECISION_SOURCE],
    ["the key registry is empty", createSignedDecisionSource({})],
  ])("refuses a valid approval when %s", (_, source) => {
    const { request, approve } = setUp();

    expectRefusal(
      () => verifyOwnerApproval({ ...request, source, artifact: approve() }),
      "decision_source_unavailable",
      ["trusted_owner_decision_source"],
    );
  });

  it("reports the missing capability before it reads the approval", () => {
    const { request } = setUp();

    expectRefusal(
      () =>
        verifyOwnerApproval({
          ...request,
          source: UNAVAILABLE_DECISION_SOURCE,
          artifact: null,
        }),
      "decision_source_unavailable",
      ["trusted_owner_decision_source"],
    );
  });

  it.each([
    ["a bare name", "Owner.Robin"],
    ["a missing approval", undefined],
    [
      "the rehearsal's name and digests",
      {
        inputDigest: BINDING.sourceInputDigest,
        decisionDigest: BINDING.decisionDigest,
        approvedBy: "Owner.Robin",
      },
    ],
  ])("refuses %s as an approval", (_, artifact) => {
    const { request } = setUp();

    expect(
      refusalOf(() => verifyOwnerApproval({ ...request, artifact })).code,
    ).toBe("invalid_approval");
  });

  it("refuses an approval without a signature", () => {
    const { request, approve } = setUp();
    const { signature: _, ...artifact } = approve();

    expectRefusal(
      () => verifyOwnerApproval({ ...request, artifact }),
      "invalid_approval",
      ["signature"],
    );
  });

  it("refuses an approval that asserts its own actor type", () => {
    const { request, approve } = setUp({ ...OWNER, actorType: "agent" });
    const artifact = { ...approve(), approverType: "human" };

    expectRefusal(
      () => verifyOwnerApproval({ ...request, artifact }),
      "invalid_approval",
    );
  });

  it("refuses any decision other than an approval", () => {
    const { request, approve } = setUp();
    const artifact = { ...approve(), decision: "rejected" };

    expectRefusal(
      () => verifyOwnerApproval({ ...request, artifact }),
      "invalid_approval",
      ["decision"],
    );
  });

  it.each(["other-key", "constructor"])(
    "refuses the unregistered key id %s",
    (keyId) => {
      const { request, approve } = setUp();
      const artifact = approve();
      const signature = { ...artifact.signature, keyId };

      expectRefusal(
        () =>
          verifyOwnerApproval({
            ...request,
            artifact: { ...artifact, signature },
          }),
        "unknown_signer",
      );
    },
  );

  it("refuses a signature from another key under a registered key id", () => {
    const { request } = setUp();
    const { approve: forge } = setUp();

    expectRefusal(
      () => verifyOwnerApproval({ ...request, artifact: forge() }),
      "signature_invalid",
    );
  });

  const editedBinding = { ...BINDING, backupId: "synthetic-backup-2" };
  it.each<[string, Partial<OwnerApprovalArtifact>]>([
    ["approvalId", { approvalId: "0b0f8a52-3c0e-4a39-8f5e-7f2f8f5f4a11" }],
    ["nonce", { nonce: "f".repeat(32) }],
    ["approverId", { approverId: "Owner.Alex" }],
    ["issuedAt", { issuedAt: minutesFromNow(-1) }],
    ["expiresAt", { expiresAt: minutesFromNow(20) }],
    [
      "binding and its digest",
      {
        binding: editedBinding,
        bindingDigest: computeBindingDigest(editedBinding),
      },
    ],
  ])("refuses an approval whose %s changed after signing", (_, edit) => {
    const { request, approve } = setUp();

    expectRefusal(
      () =>
        verifyOwnerApproval({
          ...request,
          artifact: { ...approve(), ...edit },
        }),
      "signature_invalid",
    );
  });

  it("refuses a binding that does not match its signed digest", () => {
    const { request, approve } = setUp();
    const artifact = { ...approve(), binding: editedBinding };

    expectRefusal(
      () =>
        verifyOwnerApproval({ ...request, expected: editedBinding, artifact }),
      "binding_digest_mismatch",
    );
  });

  it("refuses an approval that names someone other than the key's owner", () => {
    const { request, approve } = setUp();

    expectRefusal(
      () =>
        verifyOwnerApproval({
          ...request,
          artifact: approve({ approverId: "Owner.Alex" }),
        }),
      "approver_mismatch",
    );
  });

  it.each<[string, Partial<TrustedPrincipal>, string]>([
    ["an agent", { actorType: "agent" }, "approver_not_human"],
    ["a service", { actorType: "service" }, "approver_not_human"],
    ["a member", { role: "member" }, "approver_not_owner"],
  ])("refuses a signed approval from %s", (_, principal, code) => {
    const { request, approve } = setUp({ ...OWNER, ...principal });

    expectRefusal(
      () => verifyOwnerApproval({ ...request, artifact: approve() }),
      code,
    );
  });

  it.each(["Owner.Robin", "owner.robin"])(
    "refuses self-approval by the operator %s",
    (operatorId) => {
      const { request, approve } = setUp();

      expectRefusal(
        () =>
          verifyOwnerApproval({ ...request, operatorId, artifact: approve() }),
        "self_approval",
      );
    },
  );

  it.each(["", " Owner.Robin"])(
    "refuses the unusable operator id %j, which would hide a self-approval",
    (operatorId) => {
      const { request, approve } = setUp();

      expectRefusal(
        () =>
          verifyOwnerApproval({ ...request, operatorId, artifact: approve() }),
        "invalid_operator",
        ["operatorId"],
      );
    },
  );

  it.each([
    ["issued in the future", 1, 10, "approval_not_yet_valid"],
    ["at its expiry", -5, 0, "approval_expired"],
    ["past its expiry", -20, -10, "approval_expired"],
    ["older than the maximum age", -31, 10, "approval_stale"],
    ["valid for longer than the maximum lifetime", -5, 56, "approval_stale"],
  ])("refuses an approval %s", (_, issued, expires, code) => {
    const { request, approve } = setUp();
    const artifact = approve({
      issuedAt: minutesFromNow(issued),
      expiresAt: minutesFromNow(expires),
    });

    expectRefusal(() => verifyOwnerApproval({ ...request, artifact }), code);
  });

  it("refuses every approval when the clock is invalid", () => {
    const { request, approve } = setUp();
    const now = new Date(Number.NaN);

    expectRefusal(
      () => verifyOwnerApproval({ ...request, now, artifact: approve() }),
      "approval_not_yet_valid",
    );
  });

  it("refuses an approval that was already used", () => {
    const { request, approve } = setUp();
    const artifact = approve();
    verifyOwnerApproval({ ...request, artifact });

    expectRefusal(
      () => verifyOwnerApproval({ ...request, artifact }),
      "approval_replayed",
    );
  });

  it("refuses an approval when the store answers with a promise", () => {
    const { request, approve } = setUp();
    const consumed = {
      consume: (() => Promise.resolve(false)) as unknown as () => boolean,
    };

    expectRefusal(
      () => verifyOwnerApproval({ ...request, consumed, artifact: approve() }),
      "approval_replayed",
    );
  });

  it("keeps an approval usable after a refused attempt", () => {
    const { request, approve } = setUp();
    const artifact = approve();
    expectRefusal(
      () =>
        verifyOwnerApproval({ ...request, expected: editedBinding, artifact }),
      "binding_mismatch",
      ["backupId"],
    );

    const approval = verifyOwnerApproval({ ...request, artifact });

    expect(approval.approvalId).toBe(artifact.approvalId);
  });

  const { target, scope } = BINDING;
  const changes: [string, Partial<OwnerApprovalBinding>][] = [
    ["target.environment", { target: { ...target, environment: "staging" } }],
    ["target.projectRef", { target: { ...target, projectRef: "other" } }],
    ["target.databaseHost", { target: { ...target, databaseHost: "::1" } }],
    ["target.databaseName", { target: { ...target, databaseName: "other" } }],
    ["scope.source", { scope: { ...scope, source: "other_source" } }],
    ["scope.fixtureRunId", { scope: { ...scope, fixtureRunId: null } }],
    ["releaseRevision", { releaseRevision: "b".repeat(40) }],
    ["backupId", { backupId: "synthetic-backup-2" }],
    ["backupDigest", { backupDigest: "f".repeat(64) }],
    ["sourceInputDigest", { sourceInputDigest: "f".repeat(64) }],
    ["transformedInputDigest", { transformedInputDigest: "f".repeat(64) }],
    ["mappingVersion", { mappingVersion: 3 }],
    ["canonicalMappingVersion", { canonicalMappingVersion: 3 }],
    ["decisionDigest", { decisionDigest: "f".repeat(64) }],
    ["previewDigest", { previewDigest: "f".repeat(64) }],
  ];

  it.each(changes)(
    "refuses an approval when %s changed between preview and execution",
    (name, change) => {
      const { request, approve } = setUp();
      const expected = { ...BINDING, ...change };

      expectRefusal(
        () =>
          verifyOwnerApproval({ ...request, expected, artifact: approve() }),
        "binding_mismatch",
        [name],
      );
      expect(computeBindingDigest(expected)).not.toBe(
        computeBindingDigest(BINDING),
      );
    },
  );

  it("names every changed field and none of the values", () => {
    const { request, approve } = setUp();
    const artifact = approve();
    const expected = {
      ...BINDING,
      target: { ...target, databaseHost: "db.synthetic.test" },
      previewDigest: "f".repeat(64),
    };

    const error = refusalOf(() =>
      verifyOwnerApproval({ ...request, expected, artifact }),
    );

    expect(error.message).toBe(
      "The owner approval was refused: binding_mismatch (target.databaseHost, previewDigest)",
    );
  });

  it("keeps the values of a malformed approval out of the error", () => {
    const { request, approve } = setUp();
    const artifact = {
      ...approve(),
      approverId: "private name",
      "private key": 1,
    };

    const error = refusalOf(() =>
      verifyOwnerApproval({ ...request, artifact }),
    );

    expect(error.names).toEqual(["approverId"]);
    expect(error.message).not.toContain("private");
  });
});

describe("createSignedDecisionSource", () => {
  const ed25519 = generateKeyPairSync("ed25519");
  const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });

  it.each<[string, KeyObject | string]>([
    ["a private key", ed25519.privateKey],
    [
      "a private key in PEM form",
      ed25519.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    ],
    ["a key that is not Ed25519", rsa.publicKey],
    ["text that is not a key", "not a key"],
  ])("refuses a registry that holds %s", (_, publicKey) => {
    expectRefusal(
      () =>
        createSignedDecisionSource({
          "owner-key-1": { publicKey, principal: OWNER },
        }),
      "invalid_key_registry",
      ["publicKey"],
    );
  });
});
