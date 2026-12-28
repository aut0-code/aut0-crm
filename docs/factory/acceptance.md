# Acceptance scorecard

The scorecard compares a delivery ledger with the eight outcomes frozen in [the benchmark](benchmark.md) and shows which evidence a release or cutover claim still lacks. It keeps every attempt, so a later approval never hides the first verdict.

It is a report. It reads one JSON file and prints. It does not deploy, activate, upload, import or send anything, and a passing result authorizes none of these. Release, real import and outreach each still need their own human decision.

## Run it

Use Node 24 and the committed lockfile, from a clean checkout:

```sh
node scripts/acceptance/scorecard.ts release scripts/acceptance/pilotLedger.json
```

The first argument names the gate that decides the exit code: `release` or `cutover`. The report always shows both.

| Exit code | Meaning                                                    |
| --------- | ---------------------------------------------------------- |
| 0         | The named gate is complete                                 |
| 1         | Unexpected error                                           |
| 2         | Bad usage, or the ledger is unreadable or invalid          |
| 3         | The named gate is incomplete. The `checks` lines say why   |

`pilotLedger.json` is synthetic. Its pilot ticket got REVISE, then APPROVE on the unchanged head, then a QA PASS, and nothing is deployed. The command above exits 3 on it.

## Gates

The release gate covers P1 to P7. It needs the release revision deployed and, for each outcome:

- `work`: at least one ticket, and the last attempt of every ticket approved by someone other than its builder. The splits of a superseded ticket stand in for it.
- `qa`, `negative-control`, `readback` and `grok`: a PASS for each. A negative control passes when the check failed with the behavior removed.
- For P2 also `reconciliation` and `cleanup`.

The cutover gate covers P8 only. It needs the release gate complete, approved P8 work, and `cleanup`, `reconciliation`, `restore-point`, `readback` and `delivery-off`. P8 never counts toward the seven release outcomes, and a gap in P8 does not change the release gate.

Evidence counts only when it ran on the release revision. Otherwise its state is `stale`. It is also stale when it came too early: `readback` and `grok` must follow the deployment, and P8 evidence must follow the last Grok result on the release revision. The latest result wins, so a failure after a pass reopens the gate.

Grok accepts an outcome only after Factory has proved it. Every ticket approval and every other required check of that outcome must already be valid when Grok records its PASS. Otherwise `grok` is `stale` and Grok must accept again, then P8 evidence must follow that. This also applies when a check fails after the acceptance and passes later. Repeating a check that already passes changes nothing. An approval with an unknown finish time cannot prove the order, so it leaves `grok` stale.

A builder cannot record `qa`, `readback` or `grok` for an outcome they built, and a reviewer cannot record its `grok` result.

An outcome that is missing, blocked or abandoned stays in the denominator.

## Ledger

`scripts/acceptance/ledger.ts` defines the format. Rules worth knowing when you write one:

- Number the attempts of each ticket from 1. A ledger that drops an attempt from the start or middle is invalid.
- Add a split ticket under its parent with `kind: "split"`, and a defect with `kind: "defect"`. Both count as work, never as outcomes.
- Use `null` for an unknown cost or time. The report prints `unknown` with the known subtotal, never zero.
- Put work done outside Factory in `outsideWork`, human help in `interventions` and project setup in `setupWork`.
- Free text is not allowed. Values are commits, UTC times, numbers, fixed words or short lowercase slugs, and unknown keys are refused. Never encode a person, address or message in a slug.

The summary totals cover P1 to P7 only. The same totals for P8 follow with a `cutover_` prefix, and `setup_work` stays on its own line.

Queue time runs from queued to started, active time from started to finished. Elapsed time runs from the first queued attempt to the last finished one.

## Test it

```sh
git rev-parse HEAD
git status --porcelain
npx vitest --config vitest.config.ts --run --project scripts scripts/acceptance
```

As a negative control, make absent evidence count as a pass. Run this only in a disposable clone:

```sh
sed -i.bak 's/return kind === "grok" ? "pending" : "missing"/return "pass"/' scripts/acceptance/scorecard.ts
npx vitest --config vitest.config.ts --run --project scripts scripts/acceptance
```

The second run must fail in the tests that remove one piece of evidence. Record the commit, both commands and both results in the pull request handoff.
