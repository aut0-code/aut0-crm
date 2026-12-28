import { z } from "zod";

export const RELEASE_OUTCOMES = {
  P1: "Repeatable build and persisted follow-up",
  P2: "Synthetic workbook import",
  P3: "Accounts, contacts and deals",
  P4: "Mail and calendar capture",
  P5: "Dashboard, approvals and restrictions",
  P6: "Independent acceptance of the deployed build",
  P7: "Defect intake and retest",
} as const;
export const CUTOVER_OUTCOME = "P8";

type ReleaseId = keyof typeof RELEASE_OUTCOMES;
export type OutcomeId = ReleaseId | typeof CUTOVER_OUTCOME;

export const RELEASE_IDS = Object.keys(RELEASE_OUTCOMES) as ReleaseId[];

const EVIDENCE_KINDS = [
  "qa",
  "negative-control",
  "readback",
  "reconciliation",
  "cleanup",
  "restore-point",
  "delivery-off",
  "grok",
] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

const sanitizedLabel = z.string().regex(/^[a-z][a-z0-9-]{0,59}$/);
const commit = z.string().regex(/^[0-9a-f]{40}$/);
const utc = z.iso.datetime({ precision: 0 });
const amount = z.number().nonnegative().nullable();

const attemptSchema = z.strictObject({
  number: z.int().positive(),
  head: commit,
  base: commit,
  builder: sanitizedLabel,
  reviewer: sanitizedLabel,
  verdict: z.enum(["APPROVE", "REVISE", "BLOCKED"]).nullable(),
  queuedAt: utc,
  startedAt: utc.nullable(),
  finishedAt: utc.nullable(),
  spendUsd: amount,
});
const ticketSchema = z.strictObject({
  id: z.int().positive(),
  kind: z.enum(["issue", "split", "defect"]),
  parent: z.int().positive().nullable(),
  superseded: z.boolean(),
  attempts: z.array(attemptSchema),
});
const evidenceSchema = z.strictObject({
  kind: z.enum(EVIDENCE_KINDS),
  result: z.enum(["PASS", "FAIL", "BLOCKED"]),
  revision: commit,
  recordedBy: sanitizedLabel,
  recordedAt: utc,
  reference: sanitizedLabel,
});
const effortSchema = z.strictObject({ what: sanitizedLabel, minutes: amount });
const outcomeSchema = z.strictObject({
  id: z.enum([...RELEASE_IDS, CUTOVER_OUTCOME]),
  disposition: z.enum(["active", "blocked", "abandoned"]),
  tickets: z.array(ticketSchema),
  evidence: z.array(evidenceSchema),
  interventions: z.array(effortSchema),
  outsideWork: z.array(effortSchema),
});

export type Attempt = z.infer<typeof attemptSchema>;
export type Ticket = z.infer<typeof ticketSchema>;
export type Evidence = z.infer<typeof evidenceSchema>;
export type Outcome = z.infer<typeof outcomeSchema>;

const hasDuplicates = (values: unknown[]) =>
  new Set(values).size !== values.length;

const attemptProblem = (attempts: Attempt[]): string | undefined => {
  for (const [index, attempt] of attempts.entries()) {
    if (attempt.number !== index + 1)
      return "attempts must be numbered from 1 without gaps";
    const { queuedAt, startedAt, finishedAt } = attempt;
    const times = [
      attempts[index - 1]?.queuedAt,
      queuedAt,
      startedAt,
      finishedAt,
    ]
      .filter((time) => time != null)
      .map((time) => Date.parse(time));
    if (times.some((time, position) => time < times[position - 1]))
      return "attempt times must not go backwards";
  }
};

export const splitsOf = (ticket: Ticket, tickets: Ticket[]) =>
  tickets.filter(
    ({ kind, parent }) => kind === "split" && parent === ticket.id,
  );

const ticketProblem = (
  ticket: Ticket,
  index: number,
  tickets: Ticket[],
): string | undefined => {
  if ((ticket.kind === "issue") !== (ticket.parent === null))
    return "only split and defect tickets have a parent";
  const listedBefore = tickets.slice(0, index).map(({ id }) => id);
  if (ticket.parent !== null && !listedBefore.includes(ticket.parent))
    return "the parent must be listed earlier in this outcome";
  if (ticket.superseded && !splitsOf(ticket, tickets).length)
    return "a superseded ticket needs a split ticket";
  return attemptProblem(ticket.attempts);
};

export const ledgerSchema = z
  .strictObject({
    name: sanitizedLabel,
    release: z.strictObject({
      revision: commit,
      deployment: z
        .strictObject({ revision: commit, deployedAt: utc })
        .nullable(),
    }),
    setupWork: z.array(effortSchema),
    outcomes: z.array(outcomeSchema),
  })
  .superRefine(({ outcomes }, context) => {
    const report = (path: PropertyKey[], message: string) =>
      context.addIssue({ code: "custom", path, message });
    if (hasDuplicates(outcomes.map(({ id }) => id)))
      report(["outcomes"], "an outcome is listed twice");
    if (hasDuplicates(outcomes.flatMap((o) => o.tickets.map(({ id }) => id))))
      report(["outcomes"], "a ticket is listed twice");
    outcomes.forEach(({ tickets }, outcomeIndex) =>
      tickets.forEach((ticket, ticketIndex) => {
        const problem = ticketProblem(ticket, ticketIndex, tickets);
        if (problem)
          report(["outcomes", outcomeIndex, "tickets", ticketIndex], problem);
      }),
    );
  });

export type Ledger = z.infer<typeof ledgerSchema>;
