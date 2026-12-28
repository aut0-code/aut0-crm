# Defect intake

`scripts/acceptance/triage.ts` turns a Grok acceptance report into one Factory-shaped bug ticket, or holds it for a person (P7 in [product.md](product.md)). It has no network, GitHub or label access. `submit(report)` is a dry run. It only files when the caller passes an `IntakeAdapter`, and this repo ships none. A real adapter needs its own ticket and operator approval.

## Outcomes

| Status                 | Meaning                                                                           |
| ---------------------- | --------------------------------------------------------------------------------- |
| `rejected`             | The report is malformed or unsanitized. Errors name the field and rule, no value. |
| `held`                 | A person must decide. `reasons` lists why, and nothing reaches the adapter.       |
| `disabled`             | The report is eligible, but no adapter was passed. Returns the ticket it built.   |
| `created` / `existing` | The defect key now maps to `issueId`. A replay returns `existing`.                |

The key hashes the failing behavior (ignoring case and spacing) and the 40-character revision. The same behavior on another revision is a new defect. Adapter errors propagate, so run the report again: the lookup finds an issue that was already filed. An adapter must make `create` atomic per key and look keys up in trusted issues only.

## Holds

- `missing-proof`: no steps, evidence, expected or actual result, or the actual result is identical to the expected one. Letter case and spacing count as differences.
- `unclear-scope`: scope, kind or area is absent or unclear, or the wording says so ("out of scope", "not sure if").
- `new-feature`: the kind is `feature`, or the wording asks for one ("feature request", "please add") even when the kind is `bug`.
- `policy:sending`, `policy:privacy`, `policy:access`: the reporter named the area, or the behavior, results, steps or journey mention it.

The wording check covers the behavior, results, steps and journey, and ignores case, spacing and punctuation. It can only add a hold, and it holds some harmless reports on purpose. It is a list of English phrases, so the reporter must still set `kind`, `scope` and `areas` correctly. A plain "Sign in" at the start of a step does not count as an access change.

Evidence text never affects the decision. Ticket text keeps the reporter's literal characters. In the title and quoted blocks, `@`, `<`, the colon in `orch:`, a space at the end of a line and any whitespace other than a plain space become `\uXXXX` escapes, so mentions, comments and markers stay inert. A `\u` already in the report is escaped too, so decoding each escape once restores the original. If evidence shows a sending, privacy or access problem, the reporter must name that area.

## Sanitizing

Use synthetic data only. The check rejects emails outside `example.invalid`, phone and ID number shapes, token-like text and hidden characters. It cannot recognize a person's name or a paraphrased email, so the reporter still has to remove them.

## Retest

`evaluateRetest(defect, fixedHead, retest)` returns `verified` only when the original journey passed on `fixedHead`. Take `fixedHead` from the merged fix, not from the retest report. Any other result keeps the defect open.

## Verify

Run from a clean checkout after `npm ci`, and record the printed revision with the result:

```sh
git rev-parse HEAD
npx vitest run --config vitest.config.ts --project scripts scripts/acceptance/triage.test.ts --maxWorkers=2
```

Each negative control removes one rule in a disposable copy, and tests must then fail. `NOT APPLIED` or `NOT CAUGHT` is a failed check:

```sh
control() (
  file=scripts/acceptance/triage.ts
  copy=$(mktemp -d) && trap 'rm -rf "$copy"' EXIT
  git archive HEAD | tar -x -C "$copy" && ln -s "$PWD/node_modules" "$copy/node_modules" && cd "$copy" || exit 2
  sed "$2" "$file" >mutated.ts && [ -s mutated.ts ] && ! cmp -s "$file" mutated.ts || { echo "$1: NOT APPLIED"; exit 2; }
  mv mutated.ts "$file"
  npx vitest run --config vitest.config.ts --project scripts scripts/acceptance/triage.test.ts --maxWorkers=2 >run.log 2>&1
  grep -Eq '^ +Tests +[0-9]+ failed' run.log || { echo "$1: NOT CAUGHT"; exit 1; }
  echo "$1: caught"; grep -E '^ +(×|Tests)' run.log
)
control 'dedupe lookup' 's/if (existing) {/if (false) {/'
control 'policy hold' 's/areas.includes(area) || POLICY_TEXT\[area\].test(claims)/false/'
control 'evidence ignored' 's/\.\.\.actions\]/...actions, ...report.evidence.map((item) => item.excerpt)]/'
control 'fixed head' 's/if (!isFixedHead)/if (false)/'
```
