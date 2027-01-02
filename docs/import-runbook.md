# Import runbook

How to rehearse the one-time workbook import, what to do when it stops, and what must happen before a real one (P8 in [product.md](product.md)).

`rehearseCutover` in `scripts/import/rollback.ts` runs the whole sequence. It has no command line entry point on purpose. It refuses any database that is not on this machine, so it cannot perform the real load. Rehearse with the synthetic fixture and a disposable database only, with outreach delivery off. Never put workbook values, credentials or addresses in a ticket, log or commit.

## Rehearse

The rehearsal on synthetic data is the test suite. It builds a throwaway in-process Postgres from the committed migrations. Use Node 24 and the committed lockfile, from a clean checkout, and record the printed revision with the result:

```sh
git rev-parse HEAD
git status --porcelain
npx vitest run --config vitest.config.ts --project scripts scripts/import/cutover.test.ts --maxWorkers=2
```

Each run does this, in order:

1. **Target.** Refuse a nonlocal target before the first query.
2. **Restore point.** `captureRestorePoint` recorded a count and digest of every table the import writes. Check that it is at most 30 minutes old, unedited, of this revision and scope, and that the database still matches it. Delivery must be off, and a scope of real records must hold no marked fixtures.
3. **Preview.** Resolve every row read-only and list how each cohort differs from its expected count.
4. **Apply.** Write the batch in one transaction, bound to the exports and decisions of the preview. For a scope of real records, refuse it if marked fixtures arrived since step 2.
5. **Compare.** Before the commit, compare batch, priority, profile, suppression, firm links, eligibility and delivery with the workbook. The database refuses writes during the comparison.
6. **Commit or roll back.** Commit only if everything matches. Otherwise roll the whole batch back and check the restore point again.

The rollback needs no extra privilege and deletes nothing, so earlier manual work stays as it was. ID sequences do not go back, so later IDs can skip numbers.

## Outcomes

The evidence holds only digests, counts, codes, check names, table names and positions, with the revision. A position counts the batch's prospects from 1.

| `outcome`         | Meaning                                                                      | Next step                                                                |
| ----------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `applied`         | The batch matches and is committed.                                          | Reconcile `differences`, then keep the evidence.                         |
| `replayed`        | The scope already held this batch and it still matches. Nothing was written. | None.                                                                    |
| `rolled_back`     | The batch did not match and was never committed.                             | Check `restoreVerified`, then fix the defect behind `mismatches`.        |
| `replay_mismatch` | The scope already held this batch and it differs now. Nothing was written.   | Look for CRM work since the import. Do not apply again or undo the batch. |

`restoreVerified: false` after a rollback means the database no longer matches the restore point, and `restoreRefusal` names the reason and any tables. The usual cause is somebody else's edit during the run. That edit is kept. Find it, then capture a new restore point. For any other code, follow its row under Exceptions.

A `delivery` mismatch without a position means that delivery is on. Follow the `delivery_enabled` row.

A manual research edit counts as an override, not as a mismatch.

The import never stores the workbook's Sales Profile, because [no summary is approved yet](provider-export-mapping.md#sales-summaries). So `profile` expects it to be blank, and the relationship flag to match the workbook.

## Exceptions

A refusal throws an error with a `code`, and nothing from that run is stored. If the connection drops during the commit, the result is unknown: run again, and the outcome tells whether the batch was stored.

| Code                                                                            | What to do                                                                                                                                            |
| ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `nonlocal_target`                                                               | Stop. Unset the named variable or fix the named argument. Never work around it.                                                                       |
| `restore_point_missing`, `restore_point_invalid`, `restore_point_tampered`      | Capture a new restore point. Never edit one.                                                                                                          |
| `restore_point_stale`                                                           | It is too old, of another revision or scope, or the named tables changed. Find out what changed, then capture again.                                  |
| `delivery_enabled`                                                              | Follow the steps below this table.                                                                                                                    |
| `dirty_fixtures`                                                                | Clean up the marked fixture runs, then capture again.                                                                                                 |
| `input_digest_mismatch`, `decisions_changed`                                    | The exports or the CRM changed after the preview. Preview and review again.                                                                           |
| `crm_import_digest_mismatch`                                                    | This scope was applied from other exports. Import once only: treat the difference as CRM edits, not as a second batch.                                |
| `no_accepted_rows`, `incomplete_batch`, `crm_import_invalid`, a five-character SQLSTATE | A defect in the exports or the import. Report the code, the position and the revision.                                                        |

`delivery_enabled` has three causes, and more than one can apply:

- The error names a mail or SMS variable: that variable is set now. Remove it.
- An outreach draft in the scope is approved now. `public.crm_outreach_approval_state` lists it with `is_approved`. A decision is final, so nobody can withdraw it. Ask the draft's owner to revise the draft: the new revision starts without an approval.
- The restore point holds `"delivery": "on"`: delivery was on at its capture. It stays refused after delivery is off, and no variable is named.

Confirm that delivery is off, capture a new restore point, check that it holds `"delivery": "off"`, then run again.

Rows that the import cannot place are quarantined and never guessed. `differences` counts them by cohort and reason, and the `rejected` list of `previewImport` gives their row numbers:

- `missing_source_id`, `malformed_value`: correct the row in a fresh snapshot, or accept that it stays out.
- `duplicate_row`, `conflicting_source_id`: the snapshot must hold each source ID once.
- `shared_npi`, `source_npi_conflict`, `ambiguous_practice`, `ambiguous_rcm_firm`: a person decides which record is right. Never merge on a guess.
- `unmatched_source_id`, `quarantined_prospect`: a working row whose master row is absent or was rejected. Settle the master row first. A master row that has no other reason gets `quarantined_prospect` if the preview stops the import because of a [`Yes` with unreviewed text](provider-export-mapping.md#a-yes-with-unreviewed-text).
- `count_below_expected`, `count_above_expected`: explain the difference before anyone approves the preview.

A row left out of the import is entered in the CRM by hand after cutover. A second batch is not an option.

## Before a real cutover

No tool in this repository performs the real load, and passing this rehearsal authorizes none. It needs its own ticket and, in this order:

1. **Grok acceptance.** Grok has independently accepted P1 to P7 on the deployed release revision, after Factory proved them. The `release` gate of the [scorecard](factory/acceptance.md) is complete.
2. **Fixture cleanup.** Only the marked fixtures were removed, and the cleanup was verified.
3. **Fresh snapshot.** The owner exports the workbook again and reconciles its counts with the baseline in [product.md](product.md): 1,021 prospect IDs, 270 in the working cohort, 1,012 distinct NPIs and five do-not-contact flags. Every difference has an explanation.
4. **Backup.** The owner takes a platform backup and confirms that it can be restored. A restore point only detects changes. It cannot bring data back, and the transaction can only undo a batch before its commit.
5. **Owner gate.** The owner reviews the preview, the exceptions and the backup, and explicitly approves this one load by its input and decision digests. An agent cannot give or infer this approval. Changed exports or decisions need a new approval.

After the load, compare priority, profiles and suppression read-only and record the evidence for the scorecard's `cutover` gate. If a mismatch turns up after the commit, stop CRM edits and ask the owner whether to restore the backup, because a restore also discards every edit made since. Delivery stays off. Outreach needs a separate go-live decision.

## End of spreadsheet updates

The workbook stops being a working document at cutover:

- The owner makes it read-only before the final snapshot, so no edit falls between the snapshot and the load. It stays as an archive.
- From then on the CRM is authoritative. Sales and agents change prospects, priorities, relationships and suppression only there.
- Nothing syncs back to the workbook, and later workbook edits are never imported. The import refuses other exports for the same scope.
- If the load is rolled back or abandoned, the owner reopens the workbook, and the next attempt starts from a new snapshot.

## Negative controls

Each control removes one part of the rollback rule in a disposable copy, and the rollback test must then fail. `NOT APPLIED` or `NOT CAUGHT` is a failed check:

```sh
control() (
  file=$2
  copy=$(mktemp -d) && trap 'rm -rf "$copy"' EXIT
  git archive HEAD | tar -x -C "$copy" && ln -s "$PWD/node_modules" "$copy/node_modules" && cd "$copy" || exit 2
  sed "$3" "$file" >mutated.ts && [ -s mutated.ts ] && ! cmp -s "$file" mutated.ts || { echo "$1: NOT APPLIED"; exit 2; }
  mv mutated.ts "$file"
  npx vitest run --config vitest.config.ts --project scripts scripts/import/cutover.test.ts -t 'rolls back a mismatching batch' --maxWorkers=1 >run.log 2>&1
  grep -Eq '^ +Tests +[0-9]+ failed' run.log || { echo "$1: NOT CAUGHT"; exit 1; }
  echo "$1: caught"; grep -E '^ +(×|Tests)|^[-+] ' run.log
)
control 'mismatch ignored' scripts/import/rollback.ts 's/if (!comparison.ok) throw .*//'
control 'comparison skipped' scripts/import/apply.ts 's/await beforeCommit?.(applied);//'
```

The suite also applies the same corrupted batch without the rehearsal and shows that it commits, so the mismatch is real.
