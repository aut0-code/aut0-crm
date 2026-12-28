import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Evidence, EvidenceKind, Ledger, OutcomeId } from "./ledger.ts";

const SCRIPT = path.join(import.meta.dirname, "scorecard.ts");
const PILOT = path.join(import.meta.dirname, "pilotLedger.json");
const REPO = path.resolve(import.meta.dirname, "../..");
const RELEASE = "c".repeat(40);
const OTHER = "d".repeat(40);
const HEAD = "a".repeat(40);

let scratch: string;
beforeEach(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "scorecard-")));
});
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

const run = (gate: string, ledgerPath: string, nodeArgs: string[] = []) => {
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [...nodeArgs, SCRIPT, gate, ledgerPath],
    { encoding: "utf8" },
  );
  return { status, stdout, stderr };
};
const write = (ledger: unknown) => {
  const file = path.join(scratch, "ledger.json");
  writeFileSync(file, JSON.stringify(ledger));
  return file;
};
const report = (gate: "release" | "cutover", ledger: unknown) =>
  run(gate, write(ledger));

const section = (stdout: string, id: OutcomeId) =>
  stdout.split("\n\n").find((block) => block.startsWith(`${id} `)) ?? "";

const pilot = (): Ledger => JSON.parse(readFileSync(PILOT, "utf8"));

const evidence = (
  kind: EvidenceKind,
  recordedAt: string,
  changes: Partial<Evidence> = {},
): Evidence => ({
  kind,
  result: "PASS",
  revision: RELEASE,
  recordedBy: kind === "grok" ? "grok-bot" : "qa-lane",
  recordedAt,
  reference: `${kind}-run`,
  ...changes,
});

const BEFORE_DEPLOY = "2026-01-06T09:00:00Z";
const DEPLOYED = "2026-01-06T10:00:00Z";
const ACCEPTANCE = "2026-01-06T11:00:00Z";
const LATER = "2026-01-06T12:00:00Z";

const outcome = (
  id: OutcomeId,
  ticketId: number,
  recorded: Evidence[],
): Ledger["outcomes"][number] => ({
  id,
  disposition: "active",
  tickets: [
    {
      id: ticketId,
      kind: "issue",
      parent: null,
      superseded: false,
      attempts: [
        {
          number: 1,
          head: HEAD,
          base: OTHER,
          builder: "claude-bot",
          reviewer: "codex-bot",
          verdict: "APPROVE",
          queuedAt: "2026-01-05T09:00:00Z",
          startedAt: "2026-01-05T09:10:00Z",
          finishedAt: "2026-01-05T09:40:00Z",
          spendUsd: 0.5,
        },
      ],
    },
  ],
  evidence: recorded,
  interventions: [],
  outsideWork: [],
});

const RELEASE_IDS: OutcomeId[] = ["P1", "P2", "P3", "P4", "P5", "P6", "P7"];

const completeLedger = (): Ledger => ({
  name: "synthetic-complete",
  release: {
    revision: RELEASE,
    deployment: { revision: RELEASE, deployedAt: DEPLOYED },
  },
  setupWork: [],
  outcomes: [
    ...RELEASE_IDS.map((id, index) =>
      outcome(id, index + 1, [
        evidence("qa", BEFORE_DEPLOY),
        evidence("negative-control", BEFORE_DEPLOY),
        evidence("readback", ACCEPTANCE),
        evidence("grok", ACCEPTANCE),
        ...(id === "P2"
          ? [
              evidence("reconciliation", BEFORE_DEPLOY),
              evidence("cleanup", BEFORE_DEPLOY),
            ]
          : []),
      ]),
    ),
    outcome("P8", 8, [
      evidence("cleanup", LATER),
      evidence("reconciliation", LATER),
      evidence("restore-point", LATER),
      evidence("readback", LATER),
      evidence("delivery-off", LATER),
    ]),
  ],
});

const changeOutcome = (
  id: OutcomeId,
  change: (
    current: Ledger["outcomes"][number],
  ) => Partial<Ledger["outcomes"][number]>,
): Ledger => {
  const ledger = completeLedger();
  return {
    ...ledger,
    outcomes: ledger.outcomes.map((current) =>
      current.id === id ? { ...current, ...change(current) } : current,
    ),
  };
};
const replaceEvidence = (
  id: OutcomeId,
  kind: EvidenceKind,
  ...replacements: Evidence[]
) =>
  changeOutcome(id, (current) => ({
    evidence: [
      ...current.evidence.filter((entry) => entry.kind !== kind),
      ...replacements,
    ],
  }));

describe("pilot ledger", () => {
  it("keeps the first REVISE next to the unchanged-head APPROVE and later QA PASS", () => {
    const { status, stdout } = run("release", PILOT);

    expect(status).toBe(3);
    const p1 = section(stdout, "P1");
    expect(p1).toContain("P1 INCOMPLETE");
    expect(p1).toContain("issue #9001 first=REVISE latest=APPROVE");
    expect(p1).toMatch(/attempt 1 REVISE .*queue=0h20m active=0h45m/);
    expect(p1).toMatch(
      /attempt 2 APPROVE head=a{40} \(unchanged\) .*queue=0h30m active=0h15m/,
    );
    expect(p1).toContain("elapsed=2h00m");
    expect(p1).toMatch(/evidence qa PASS revision=a{40}/);
    expect(p1).toContain("outside-work repair-qa-lane 0h45m");
    expect(p1).toContain("grok=pending");
    expect(stdout).toContain("recovered=1\n");
  });

  it("reports the missing deployment, unknown spend and pending Grok result", () => {
    const { stdout } = run("release", PILOT);

    expect(stdout).toContain("failure=release:incomplete");
    expect(stdout).toContain("deployed_revision=missing");
    expect(stdout).toContain("spend=unknown (known $1.25, 2 unknown)");
    expect(stdout).toContain("grok_accepted=0/7");
    expect(stdout).toContain("outside_work=entries:1 time:0h45m");
  });

  it("counts split tickets as work without adding outcomes", () => {
    const ledger = pilot();
    const withoutSplits = {
      ...ledger,
      outcomes: ledger.outcomes.filter(({ id }) => id !== "P2"),
    };

    const { stdout } = run("release", PILOT);
    const { stdout: before } = report("release", withoutSplits);

    expect(before).toContain("tickets=issues:1 splits:0 defects:0");
    expect(stdout).toContain("tickets=issues:2 splits:2 defects:0");
    expect(before).toContain("outcomes_accepted=0/7 (P8 is separate)");
    expect(stdout).toContain("outcomes_accepted=0/7 (P8 is separate)");
  });
});

describe("gates", () => {
  it("completes both gates when every check is recorded", () => {
    const ledger = write(completeLedger());

    const release = run("release", ledger);
    const cutover = run("cutover", ledger);

    expect(release.status).toBe(0);
    expect(release.stdout).toContain("outcomes_accepted=7/7");
    expect(cutover.status).toBe(0);
    expect(cutover.stdout).toContain("cutover_gate=COMPLETE");
  });

  it.each<[OutcomeId, EvidenceKind, string]>([
    ["P1", "negative-control", "missing"],
    ["P1", "readback", "missing"],
    ["P3", "qa", "missing"],
    ["P6", "grok", "pending"],
    ["P2", "cleanup", "missing"],
    ["P2", "reconciliation", "missing"],
  ])("keeps both gates incomplete without %s %s", (id, kind, state) => {
    const ledger = write(replaceEvidence(id, kind));

    const release = run("release", ledger);

    expect(release.status).toBe(3);
    expect(section(release.stdout, id)).toContain(`${kind}=${state}`);
    expect(run("cutover", ledger).status).toBe(3);
  });

  it.each<EvidenceKind>([
    "cleanup",
    "reconciliation",
    "restore-point",
    "readback",
    "delivery-off",
  ])("keeps only the cutover gate incomplete without P8 %s", (kind) => {
    const ledger = write(replaceEvidence("P8", kind));

    const cutover = run("cutover", ledger);

    expect(cutover.status).toBe(3);
    expect(section(cutover.stdout, "P8")).toContain(`${kind}=missing`);
    expect(run("release", ledger).status).toBe(0);
  });

  it.each<[string, OutcomeId, EvidenceKind, string, Evidence[]]>([
    [
      "a readback recorded by the builder",
      "P1",
      "readback",
      "not-independent",
      [evidence("readback", ACCEPTANCE, { recordedBy: "claude-bot" })],
    ],
    [
      "a Grok result recorded by the reviewer",
      "P1",
      "grok",
      "not-independent",
      [evidence("grok", ACCEPTANCE, { recordedBy: "codex-bot" })],
    ],
    [
      "QA of another revision",
      "P1",
      "qa",
      "stale",
      [evidence("qa", LATER, { revision: HEAD })],
    ],
    [
      "a readback from before the deployment",
      "P1",
      "readback",
      "stale",
      [evidence("readback", BEFORE_DEPLOY)],
    ],
    [
      "a failure after a pass",
      "P1",
      "grok",
      "fail",
      [
        evidence("grok", LATER, { result: "FAIL" }),
        evidence("grok", ACCEPTANCE),
      ],
    ],
    [
      "a cleanup from before the acceptance",
      "P8",
      "cleanup",
      "stale",
      [evidence("cleanup", BEFORE_DEPLOY)],
    ],
  ])("does not accept %s", (_, id, kind, state, replacements) => {
    const { status, stdout } = report(
      "cutover",
      replaceEvidence(id, kind, ...replacements),
    );

    expect(status).toBe(3);
    expect(section(stdout, id)).toContain(`${kind}=${state}`);
  });

  it.each([
    ["missing", null],
    [OTHER, { revision: OTHER, deployedAt: DEPLOYED }],
  ])(
    "keeps the release incomplete when the deployment is %s",
    (shown, deployment) => {
      const ledger = completeLedger();

      const { status, stdout } = report("release", {
        ...ledger,
        release: { ...ledger.release, deployment },
      });

      expect(status).toBe(3);
      expect(stdout).toContain(`deployed_revision=${shown}`);
    },
  );

  it("keeps a blocked outcome in the denominator", () => {
    const { status, stdout } = report(
      "release",
      changeOutcome("P4", () => ({ disposition: "blocked" })),
    );

    expect(status).toBe(3);
    expect(stdout).toContain("outcomes_accepted=6/7");
    expect(section(stdout, "P4")).toContain("work=blocked");
  });

  it("does not accept work its own builder reviewed", () => {
    const { status, stdout } = report(
      "release",
      changeOutcome("P1", ({ tickets }) => ({
        tickets: tickets.map((ticket) => ({
          ...ticket,
          attempts: ticket.attempts.map((attempt) => ({
            ...attempt,
            reviewer: attempt.builder,
          })),
        })),
      })),
    );

    expect(status).toBe(3);
    expect(section(stdout, "P1")).toContain("work=unapproved");
  });
});

describe("ledger validation", () => {
  it("rejects a ledger that drops the first attempt", () => {
    const ledger = pilot();
    const [p1, ...others] = ledger.outcomes;
    const [ticket] = p1.tickets;

    const { status, stdout, stderr } = report("release", {
      ...ledger,
      outcomes: [
        {
          ...p1,
          tickets: [{ ...ticket, attempts: ticket.attempts.slice(1) }],
        },
        ...others,
      ],
    });

    expect(status).toBe(2);
    expect(stdout).toContain("failure=ledger:invalid");
    expect(stderr).toContain("attempts must be numbered from 1 without gaps");
  });

  it.each([
    ["an address as a value", { name: "person@example.invalid" }],
    ["an address as a key", { "person@example.invalid": true }],
  ])("rejects %s without repeating it", (_, extra) => {
    const { status, stdout, stderr } = report("release", {
      ...completeLedger(),
      ...extra,
    });

    expect(status).toBe(2);
    expect(stdout).toContain("failure=ledger:invalid");
    expect(stdout + stderr).not.toContain("person");
  });

  it("rejects a request to activate the release", () => {
    const { status } = report("release", {
      ...completeLedger(),
      activate: true,
    });

    expect(status).toBe(2);
  });

  it("fails clearly when the ledger is not JSON", () => {
    const file = path.join(scratch, "broken.json");
    writeFileSync(file, "{");

    const { status, stdout } = run("release", file);

    expect(status).toBe(2);
    expect(stdout).toContain("failure=ledger:unreadable");
  });
});

describe("side effects", () => {
  // Node's permission model denies writes and child processes. Node 24 has no
  // network permission, so a preload makes any connection fail the run.
  it("reports a complete ledger without writes, child processes or network", () => {
    const ledger = write(completeLedger());
    const preload = `import net from "node:net";
import dgram from "node:dgram";
const refuse = () => { process.exit(99); };
net.Socket.prototype.connect = refuse;
dgram.createSocket = refuse;
globalThis.fetch = refuse;`;

    const { status, stdout } = run("cutover", ledger, [
      "--permission",
      `--allow-fs-read=${REPO}/`,
      `--allow-fs-read=${scratch}/`,
      `--import=data:text/javascript,${encodeURIComponent(preload)}`,
    ]);

    expect(status).toBe(0);
    expect(stdout).toContain("authorizes=nothing");
    expect(readdirSync(scratch)).toEqual(["ledger.json"]);
  });
});
