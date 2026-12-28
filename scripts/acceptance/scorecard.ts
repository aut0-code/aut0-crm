// Reports delivery against the frozen outcomes P1 to P8 and says which evidence
// a release or cutover claim still lacks. See docs/factory/acceptance.md.
//
//   node scripts/acceptance/scorecard.ts <release|cutover> <ledger.json>
//
// It only reads the ledger and prints. Exit codes:
//   0  the named gate is complete
//   1  unexpected error
//   2  bad usage, or the ledger is unreadable or invalid
//   3  the named gate is incomplete

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  CUTOVER_OUTCOME,
  ledgerSchema,
  RELEASE_IDS,
  RELEASE_OUTCOMES,
  splitsOf,
  type Attempt,
  type Evidence,
  type EvidenceKind,
  type Ledger,
  type Outcome,
  type OutcomeId,
  type Ticket,
} from "./ledger.ts";

const CUTOVER_TITLE = "Fixture cleanup and real import cutover";

const RELEASE_EVIDENCE: EvidenceKind[] = [
  "qa",
  "negative-control",
  "readback",
  "grok",
];
const REQUIRED_EVIDENCE: Record<OutcomeId, EvidenceKind[]> = {
  P1: RELEASE_EVIDENCE,
  P2: [...RELEASE_EVIDENCE, "reconciliation", "cleanup"],
  P3: RELEASE_EVIDENCE,
  P4: RELEASE_EVIDENCE,
  P5: RELEASE_EVIDENCE,
  P6: RELEASE_EVIDENCE,
  P7: RELEASE_EVIDENCE,
  P8: [
    "cleanup",
    "reconciliation",
    "restore-point",
    "readback",
    "delivery-off",
  ],
};
const DEPLOYED_EVIDENCE: EvidenceKind[] = ["readback", "grok"];

type Check = { name: string; state: string };

const isApproval = ({ verdict, builder, reviewer }: Attempt) =>
  verdict === "APPROVE" && builder !== reviewer;

const isApproved = (ticket: Ticket, tickets: Ticket[]): boolean => {
  if (ticket.superseded)
    return splitsOf(ticket, tickets).every((split) =>
      isApproved(split, tickets),
    );
  const last = ticket.attempts.at(-1);
  return last !== undefined && isApproval(last);
};

const workState = ({ disposition, tickets }: Outcome): string => {
  if (disposition !== "active") return disposition;
  if (!tickets.length) return "missing";
  return tickets.every((ticket) => isApproved(ticket, tickets))
    ? "pass"
    : "unapproved";
};

const isIndependent = ({ kind, recordedBy }: Evidence, outcome: Outcome) => {
  const attempts = outcome.tickets.flatMap((ticket) => ticket.attempts);
  if (["qa", "readback", "grok"].includes(kind))
    if (attempts.some(({ builder }) => builder === recordedBy)) return false;
  return (
    kind !== "grok" || !attempts.some(({ reviewer }) => reviewer === recordedBy)
  );
};

const recordedTime = ({ recordedAt }: Evidence) => Date.parse(recordedAt);
const latestTime = (entries: Evidence[]) =>
  Math.max(...entries.map(recordedTime));

const currentEvidence = (
  kind: EvidenceKind,
  outcome: Outcome,
  revision: string,
  notBefore: number,
) =>
  outcome.evidence.filter(
    (entry) =>
      entry.kind === kind &&
      entry.revision === revision &&
      recordedTime(entry) >= notBefore,
  );

const evidenceState = (
  kind: EvidenceKind,
  outcome: Outcome,
  revision: string,
  notBefore: number,
): string => {
  if (!outcome.evidence.some((entry) => entry.kind === kind))
    return kind === "grok" ? "pending" : "missing";
  const current = currentEvidence(kind, outcome, revision, notBefore);
  if (!current.length) return "stale";
  const latestAt = latestTime(current);
  const latest = current.filter((entry) => recordedTime(entry) === latestAt);
  const unmet = latest.find(({ result }) => result !== "PASS");
  if (unmet) return unmet.result.toLowerCase();
  return latest.every((entry) => isIndependent(entry, outcome))
    ? "pass"
    : "not-independent";
};

const approvedSince = ({ attempts }: Ticket): number => {
  const lastUnapproved = attempts.findLastIndex((a) => !isApproval(a));
  const finishedAt = attempts[lastUnapproved + 1]?.finishedAt;
  return finishedAt ? Date.parse(finishedAt) : Infinity;
};

const passingSince = (entries: Evidence[], outcome: Outcome): number => {
  const counts = (entry: Evidence) =>
    entry.result === "PASS" && isIndependent(entry, outcome);
  const lastUnmetAt = latestTime(entries.filter((entry) => !counts(entry)));
  return Math.min(
    ...entries
      .filter((entry) => counts(entry) && recordedTime(entry) > lastUnmetAt)
      .map(recordedTime),
  );
};

// When the work and Factory evidence last became valid, or Infinity if they
// are not. Repeating a passing check does not move this time.
const factoryReadyAt = (
  outcome: Outcome,
  revision: string,
  notBefore: (kind: EvidenceKind) => number,
): number =>
  Math.max(
    ...outcome.tickets
      .filter(({ superseded }) => !superseded)
      .map(approvedSince),
    ...REQUIRED_EVIDENCE[outcome.id]
      .filter((kind) => kind !== "grok")
      .map((kind) =>
        passingSince(
          currentEvidence(kind, outcome, revision, notBefore(kind)),
          outcome,
        ),
      ),
  );

const checkState = (
  kind: EvidenceKind,
  outcome: Outcome,
  revision: string,
  notBefore: (kind: EvidenceKind) => number,
): string => {
  const state = evidenceState(kind, outcome, revision, notBefore(kind));
  if (kind !== "grok" || state !== "pass") return state;
  const acceptedAt = latestTime(
    currentEvidence(kind, outcome, revision, notBefore(kind)),
  );
  return acceptedAt >= factoryReadyAt(outcome, revision, notBefore)
    ? "pass"
    : "stale";
};

const checkOutcome = (
  outcome: Outcome,
  revision: string,
  notBefore: (kind: EvidenceKind) => number,
): Check[] => [
  { name: "work", state: workState(outcome) },
  ...REQUIRED_EVIDENCE[outcome.id].map((kind) => ({
    name: kind,
    state: checkState(kind, outcome, revision, notBefore),
  })),
];

const isMet = ({ state }: Check) => state === "pass";
const isAccepted = ({ checks }: { checks: Check[] }) => checks.every(isMet);

const emptyOutcome = (id: OutcomeId): Outcome => ({
  id,
  disposition: "active",
  tickets: [],
  evidence: [],
  interventions: [],
  outsideWork: [],
});

const buildScorecard = (ledger: Ledger) => {
  const { revision, deployment } = ledger.release;
  const deployedAt =
    deployment?.revision === revision
      ? Date.parse(deployment.deployedAt)
      : Infinity;
  const find = (id: OutcomeId) =>
    ledger.outcomes.find((outcome) => outcome.id === id) ?? emptyOutcome(id);

  const rows = RELEASE_IDS.map((id) => {
    const outcome = find(id);
    const checks = checkOutcome(outcome, revision, (kind) =>
      DEPLOYED_EVIDENCE.includes(kind) ? deployedAt : -Infinity,
    );
    return { outcome, title: RELEASE_OUTCOMES[id] as string, checks };
  });
  const release = deployedAt < Infinity && rows.every(isAccepted);

  const acceptances = rows.flatMap(({ outcome }) =>
    currentEvidence("grok", outcome, revision, deployedAt),
  );
  const acceptedAt = release ? latestTime(acceptances) : Infinity;
  const cutoverOutcome = find(CUTOVER_OUTCOME);
  const cutoverRow = {
    outcome: cutoverOutcome,
    title: CUTOVER_TITLE,
    checks: checkOutcome(cutoverOutcome, revision, () => acceptedAt),
  };

  return {
    ledger,
    rows,
    cutoverRow,
    gates: { release, cutover: release && isAccepted(cutoverRow) },
  };
};

type Scorecard = ReturnType<typeof buildScorecard>;
type Total = { known: number; unknown: number };

const total = (values: (number | null)[]): Total => ({
  known: values.reduce<number>((sum, value) => sum + (value ?? 0), 0),
  unknown: values.filter((value) => value === null).length,
});

const formatMinutes = (minutes: number) => {
  const rounded = Math.round(minutes);
  return `${Math.floor(rounded / 60)}h${String(rounded % 60).padStart(2, "0")}m`;
};
const formatUsd = (usd: number) => `$${usd.toFixed(2)}`;

const formatTotal = (
  values: (number | null)[],
  format: (value: number) => string,
) => {
  const { known, unknown } = total(values);
  return unknown
    ? `unknown (known ${format(known)}, ${unknown} unknown)`
    : format(known);
};
const formatOne = (value: number | null, format: (value: number) => string) =>
  value === null ? "unknown" : format(value);

const formatEffort = (entries: Outcome["outsideWork"]) =>
  `entries:${entries.length} time:${formatTotal(
    entries.map(({ minutes }) => minutes),
    formatMinutes,
  )}`;

const MINUTE_MS = 60_000;
const minutesBetween = (from: string | null, to: string | null) =>
  from && to ? (Date.parse(to) - Date.parse(from)) / MINUTE_MS : null;
const queueMinutes = ({ queuedAt, startedAt }: Attempt) =>
  minutesBetween(queuedAt, startedAt);
const activeMinutes = ({ startedAt, finishedAt }: Attempt) =>
  minutesBetween(startedAt, finishedAt);

const elapsedMinutes = (tickets: Ticket[]) => {
  const attempted = tickets.filter(({ attempts }) => attempts.length);
  const starts = attempted.map(({ attempts }) =>
    Date.parse(attempts[0].queuedAt),
  );
  const finishes = attempted.map(({ attempts }) =>
    Date.parse(attempts.at(-1)?.finishedAt ?? ""),
  );
  const elapsed = (Math.max(...finishes) - Math.min(...starts)) / MINUTE_MS;
  return Number.isFinite(elapsed) ? elapsed : null;
};

const renderAttempt = (attempt: Attempt, previous: Attempt | undefined) =>
  [
    `    attempt ${attempt.number} ${attempt.verdict ?? "PENDING"}`,
    `head=${attempt.head}${attempt.head === previous?.head ? " (unchanged)" : ""}`,
    `base=${attempt.base}`,
    `builder=${attempt.builder}`,
    `reviewer=${attempt.reviewer}`,
    `queue=${formatOne(queueMinutes(attempt), formatMinutes)}`,
    `active=${formatOne(activeMinutes(attempt), formatMinutes)}`,
    `spend=${formatOne(attempt.spendUsd, formatUsd)}`,
  ].join(" ");

const renderTicket = ({ id, kind, parent, superseded, attempts }: Ticket) => [
  [
    `  ${kind} #${id}`,
    parent === null ? "" : ` of #${parent}`,
    superseded ? " superseded by its splits" : "",
    ` first=${attempts.length ? (attempts[0].verdict ?? "PENDING") : "NONE"}`,
    ` latest=${attempts.at(-1)?.verdict ?? "PENDING"}`,
  ].join(""),
  ...attempts.map((attempt, index) =>
    renderAttempt(attempt, attempts[index - 1]),
  ),
];

const renderEffort = (label: string, entries: Outcome["outsideWork"]) =>
  entries.map(
    ({ what, minutes }) =>
      `  ${label} ${what} ${formatOne(minutes, formatMinutes)}`,
  );

const renderOutcome = ({ outcome, title, checks }: Scorecard["rows"][number]) =>
  [
    `${outcome.id} ${isAccepted({ checks }) ? "ACCEPTED" : "INCOMPLETE"} ${title}`,
    `  elapsed=${formatOne(elapsedMinutes(outcome.tickets), formatMinutes)}`,
    ...outcome.tickets.flatMap(renderTicket),
    ...outcome.evidence.map(
      (e) =>
        `  evidence ${e.kind} ${e.result} revision=${e.revision} by=${e.recordedBy} at=${e.recordedAt} ref=${e.reference}`,
    ),
    ...renderEffort("intervention", outcome.interventions),
    ...renderEffort("outside-work", outcome.outsideWork),
    `  checks ${checks.map(({ name, state }) => `${name}=${state}`).join(" ")}`,
  ].join("\n");

const renderTotals = (outcomes: Outcome[], prefix = ""): string[] => {
  const tickets = outcomes.flatMap((outcome) => outcome.tickets);
  const attempts = tickets.flatMap((ticket) => ticket.attempts);
  const reviewed = tickets.filter((ticket) => ticket.attempts[0]?.verdict);
  const firstPass = reviewed.filter(
    (ticket) => ticket.attempts[0].verdict === "APPROVE",
  );
  const recovered = reviewed.filter(
    ({ attempts }) =>
      attempts[0].verdict !== "APPROVE" &&
      attempts.at(-1)?.verdict === "APPROVE",
  );
  const count = (kind: Ticket["kind"]) =>
    tickets.filter((ticket) => ticket.kind === kind).length;
  return [
    `tickets=issues:${count("issue")} splits:${count("split")} defects:${count("defect")}`,
    `first_pass=${firstPass.length}/${reviewed.length} reviewed tickets`,
    `recovered=${recovered.length}`,
    `attempts=${attempts.length}`,
    `first_dispatch=${attempts.map(({ queuedAt }) => queuedAt).sort()[0] ?? "none"}`,
    `queue=${formatTotal(attempts.map(queueMinutes), formatMinutes)}`,
    `active=${formatTotal(attempts.map(activeMinutes), formatMinutes)}`,
    `spend=${formatTotal(
      attempts.map(({ spendUsd }) => spendUsd),
      formatUsd,
    )}`,
    `interventions=${formatEffort(outcomes.flatMap((o) => o.interventions))}`,
    `outside_work=${formatEffort(outcomes.flatMap((o) => o.outsideWork))}`,
  ].map((line) => `${prefix}${line}`);
};

const renderSummary = ({ ledger, rows, cutoverRow, gates }: Scorecard) => {
  const met = (name: string) =>
    rows.filter(({ checks }) => checks.some((c) => c.name === name && isMet(c)))
      .length;
  const { revision, deployment } = ledger.release;
  return [
    `release_revision=${revision}`,
    `deployed_revision=${deployment?.revision ?? "missing"}`,
    `release_gate=${gates.release ? "COMPLETE" : "INCOMPLETE"}`,
    `cutover_gate=${gates.cutover ? "COMPLETE" : "INCOMPLETE"}`,
    `outcomes_accepted=${rows.filter(isAccepted).length}/${rows.length} (P8 is separate)`,
    `grok_accepted=${met("grok")}/${rows.length}`,
    ...renderTotals(rows.map(({ outcome }) => outcome)),
    ...renderTotals([cutoverRow.outcome], "cutover_"),
    `setup_work=${formatEffort(ledger.setupWork)}`,
    "authorizes=nothing",
  ].join("\n");
};

const renderScorecard = (card: Scorecard): string =>
  [
    renderSummary(card),
    ...[...card.rows, card.cutoverRow].map(renderOutcome),
  ].join("\n\n");

const print = (lines: string[]) =>
  process.stdout.write(`${lines.join("\n")}\n`);

const refuse = (failure: string, detail: string): number => {
  print(["check=acceptance-scorecard", "result=FAIL", `failure=${failure}`]);
  console.error(detail);
  return 2;
};

const readLedger = (path: string) => {
  try {
    const text = readFileSync(path, "utf8");
    return { text, json: JSON.parse(text) as unknown };
  } catch {
    return null;
  }
};

const main = ([gate, path, ...rest]: string[]): number => {
  if ((gate !== "release" && gate !== "cutover") || !path || rest.length)
    return refuse(
      "usage",
      "Usage: node scripts/acceptance/scorecard.ts <release|cutover> <ledger.json>",
    );
  const file = readLedger(path);
  if (!file)
    return refuse("ledger:unreadable", "The ledger is not readable JSON.");
  const parsed = ledgerSchema.safeParse(file.json);
  if (!parsed.success)
    return refuse(
      "ledger:invalid",
      // Built-in messages can quote a rejected key, so only custom ones print.
      parsed.error.issues
        .map(
          (issue) =>
            `${issue.path.join(".") || "ledger"}: ${issue.code === "custom" ? issue.message : issue.code}`,
        )
        .join("\n"),
    );
  const card = buildScorecard(parsed.data);
  const isComplete = card.gates[gate];
  print([
    "check=acceptance-scorecard",
    `gate=${gate}`,
    `result=${isComplete ? "PASS" : "FAIL"}`,
    ...(isComplete ? [] : [`failure=${gate}:incomplete`]),
    `ledger=${parsed.data.name}`,
    `ledger_sha256=${createHash("sha256").update(file.text).digest("hex")}`,
    renderScorecard(card),
  ]);
  return isComplete ? 0 : 3;
};

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
