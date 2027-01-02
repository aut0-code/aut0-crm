# Provider export mapping

How to turn the five read-only provider research exports into the `master.csv` and `working.csv` that the one-time import reads (P2 and P8 in [product.md](product.md), and the [import runbook](import-runbook.md)).

The conversion is offline. It reads five CSV files, writes two and has no database or network access. It converts what the canonical format can hold and flags the rest. It never guesses.

## Run it

Use Node 24 and the committed lockfile. The first argument holds the exports, the second receives the output:

```sh
node scripts/import/providerExports.ts scripts/import/fixtures/provider-exports "$(mktemp -d)"
```

This converts the fictional fixtures. **With real exports, both directories are private.** Keep them outside the repository, and never put a value from them in a ticket, log or commit.

The command converts the exports, then runs the result through the import's real parser and resolver, against an empty CRM. It prints the evidence as JSON, without IDs or cell values. Give a third argument to [write it to a file](#reconciliation-and-evidence) instead.

`convertProviderExports` returns the same fields, plus the accepted IDs, the working priorities, the source row of every held prospect, a [`review` list](#review) and a private reference to every [summary](#sales-summaries), [specialty](#specialties) and [source](#sources-that-wait-for-review) that waits for review.

Equivalent exports give byte-identical output. The order of rows and columns, LF or CRLF line endings and spaces around a value make no difference.

## Default-blank policy

A summary, and a specialty or source that is not on a reviewed list, is left blank and flagged instead of copied. No check approves a summary.

| Source text | If the prospect is otherwise valid | Private reference |
| --- | --- | --- |
| Any `profile_summary` | Sales Profile is blank, and it counts as `summary_pending_review`. See [Sales summaries](#sales-summaries). | `summaryPendingReview` |
| A `specialty` that is not [known](#specialties) | Specialty is blank, and it counts as `specialty_pending_review`. | `specialtyPendingReview` |
| A `research_source` that is not [reviewed](#research-sources) | The source is left out of Research Source, and it counts as `source_pending_review`. The [other sources](#combined-values) of the prospect stay. | `sourcePendingReview` |

**A sensitive cell comes first.** If the [screen](#sensitive-text) finds one, the prospect is held as `sensitive_text`. It is not in `master.csv`, its working rows are held as `held_prospect`, its firm links are not written, and it gets no reference. It is never accepted with only a blank field.

- **Field validation:** [names](#names) and [practices, firms and places](#practices-firms-and-places) cannot be left blank safely, so a value without the right form holds the prospect.
- **Source validation:** `readSourceReference` reads the cell as it is in the export. It never joins the parts of a value that a line break splits, so a [split link](#split-links) cannot become a valid source.
- **Private references:** each has only the `prospectId`, the `field` and a SHA-256 `digest`. `convertProviderExports` returns them, and the command never prints them.
- **Import and replay:** `applyImport` and `apply_import_batch` store a blank Sales Profile whatever the workbook holds. Only an approval record may supply a summary, and there is none yet.

### Proof

The `i1-default-blank-e2e` tests put generated sentences in the summary, the specialty and the source of both files of one synthetic workbook. They follow it through the conversion, both CSV files, the resolver, the import and its replay in a local test database:

```sh
npx vitest run --project scripts scripts/import/providerExports.test.ts -t "i1-default-blank-e2e" --maxWorkers=2
```

Each sentence has a canary, which must be in no output, evidence, log or database table. Two negative controls bypass the source check and copy the raw summaries, and show that the canary check then finds them. Every input is synthetic. Never add text from a real export to these tests.

## Columns

This is version 2 of the mapping, `PROVIDER_EXPORT_MAPPING` in `scripts/import/providerExports.ts`. Every column must be present under exactly this name. A change here needs a new version.

| File | Column | Becomes | Decision |
| --- | --- | --- | --- |
| all five | `prospect_id` | Prospect ID | The stable ID, and the only key between the files. |
| `prospects.csv` | `npi` | NPI | Blank means unknown. |
| | `provider_name` | First Name, Last Name | Only a plain given name and family name, in that order. A [placeholder or an organization](#names) is not a person. |
| | `facility_name`, `group_name` | Practice Name | Either one, or both if they agree. Only an [organization name](#practices-firms-and-places). A [missing-value label](#missing-value-labels) counts as blank. |
| | `city`, `state` | Practice City, Practice State | Only a [place name and a US state or territory code](#practices-firms-and-places). A [missing-value label](#missing-value-labels) counts as blank. |
| | `specialty` | Specialty | Only a [known specialty](#specialties). Any other is left blank and waits for review. |
| | `lead_score` | Research Score | |
| | `do_not_contact` | Do Not Contact | Yes or No. Blank means unknown, not No. |
| | `phone`, `email` | Practice Phone, Practice Email | The export does not say whom they reach, so they never count as direct. |
| | `research_source` | Research Source | Only a [reviewed source](#research-sources), without the query and fragment of its links. Any other is left out and flagged. [Combined](#combined-values) with the sources of the profiles. |
| | `notes` | *left out* | Unreviewed text can hold case details. |
| `working_list.csv` | `rank` | Working Priority | |
| | `Do we know them?` | Known Relationship | Yes or No. Blank means unknown, not No. |
| | `Did we reach out to them?` | *review* | Never written, because it has no date, channel or outcome. Any answer is [flagged](#review) as `undated_outreach`. |
| `sales_profiles.csv` | `profile_summary` | Sales Profile, *always blank* | Read and screened, but [never written](#sales-summaries). |
| | `research_source` | Research Source | The same checks as in `prospects.csv`, and [combined](#combined-values) with that source. |
| `prospect_firm_links.csv` | `firm_name` | RCM Firm | Only an [organization name](#practices-firms-and-places). A [missing-value label](#missing-value-labels) counts as blank. |
| | `relationship_type` | *checked* | Must be `RCM`. Never written. |
| `npi_quarantine.csv` | `npi` | *matched* | Finds the prospect by NPI, by its digits only. |
| | `quarantine_reason` | *left out* | Free text about an identity problem. |

Practice Zip, Direct Email, Direct Phone and the three Last Outreach columns have no source, so they stay blank.

### Combined values

One ID can have several rows in `sales_profiles.csv`, and a source in both files:

- **Research Source** has every different [reviewed source](#research-sources) of the ID, joined by ` | `, as in `Synthetic directory | Synthetic registry`. A source that fails the check is left out. If none is left, Research Source is blank.
- **Sales Profile** is always blank. The [reference](#sales-summaries) to the summaries covers all of them, joined the same way. Their length makes no difference.

The values are in code unit order, so the order of the rows makes no difference. Values that differ only in upper and lower case are the same, and the first one is used. This does not apply to a word with a digit, `/`, `_` or `=`, because the case of a link or document ID can matter.

### Missing-value labels

Text such as `Not Provided`, `N/A`, `Unknown`, `Private Practice` or `-` names nothing. In `prospect_id`, `provider_name`, `facility_name`, `group_name`, `city`, `state` and `firm_name` it counts as blank, so two prospects never share a practice, a firm or an ID called `Unknown`. The usual rules for a blank value then apply.

A value is a label only if both of these are true, by the word lists in `scripts/import/providerExportText.ts`:

- Every word is in `LABEL_WORDS`, so `Unknown Creek Clinic` is kept.
- It says that the value is missing. It is a single word, holds one of `MISSING_WORDS`, ends in one of `MISSING_LAST_WORDS`, or names only an arrangement, such as `Private Practice`. So `N/A (Not Provided)` is a label, and `First State Clinic` is kept.

The lists are not complete, so check the practices in a preview for others. A US state or territory code in `state` is never a label, so `ID` stays Idaho. Neither is a code in another Unicode form. One with circled letters is not read as blank, so the [form check](#practices-firms-and-places) holds it.

## Refusals

A defective file stops the whole run with exit code 1, before anything is written. The message names the code, the file and the position, never a value.

| Code | Meaning |
| --- | --- |
| `unreadable_file` | One of the five files is absent or cannot be read. |
| `invalid_encoding`, `malformed_csv` | The file is not UTF-8, or its quoting is broken. A cell that contains a quote must be quoted as a whole, with each inner quote doubled: `"says ""east"""`. |
| `missing_column`, `duplicate_column` | A declared column is absent, or is there twice. |
| `unknown_column` | A column is not in the table above, or a cell lies past the header row. A column that is blank throughout, header included, is ignored. |
| `uneven_row` | A row that is not blank ends before the last declared column, or has more cells than the header row. A comma too few or too many moves values into other columns, such as a `Yes` out of `do_not_contact`. |
| `input_changed` | A file was edited during the run. Export again. |
| `output_exists` | The output directory holds an earlier result, or the evidence file exists. Use an empty directory and a new file. |
| `output_not_separate` | The output directory is the input directory or inside it. Only the command checks this. |
| `evidence_not_separate` | The evidence file would be in the input or output directory. See [Reconciliation and evidence](#reconciliation-and-evidence). |
| `unwritable_output` | The output directory or a file cannot be written, or the directory of the evidence file does not exist. The message never has the path. The command creates all its files or none, so correct the cause and run the same command again. It needs a file system with hard links, which exFAT lacks. If it cannot clean up, a warning names a `.provider-exports-` directory to check and delete. |

The command prints any other failure as `unexpected_error` only, because the system's own message can have a private path.

## Exceptions

A held prospect is in neither output file, and neither are its working rows. The one exception is a `Yes` that is [written without its unreviewed text](#a-yes-with-unreviewed-text). If an ID has several rows, a hold on one holds them all.

| Code | Meaning |
| --- | --- |
| `ambiguous_name` | The name is not two plain words, or one is a [title, credential, placeholder or organization word](#names). |
| `ambiguous_practice` | `facility_name` and `group_name` differ. |
| `multiple_facts` | One ID has different RCM firms or answers to `Do we know them?`, or its rows have different specialties and one of them is not [known](#specialties). Different summaries and sources are [combined](#combined-values) instead. |
| `unrepresentable_link` | A firm link is not `RCM`, or names no firm. |
| `quarantined` | The ID or the NPI is in `npi_quarantine.csv`. |
| `shared_npi` | Two IDs claim one NPI. |
| `suppression_conflict` | The rows of one ID in `prospects.csv` have different answers in `do_not_contact`, and one of them is or may be a `Yes`. See [Suppression](#suppression). |
| `sensitive_text` | A cell that would be written, or several summaries or sources of one ID together, look like patient or dispute details, raw mail, an attachment or unrelated mail. See [Sensitive text](#sensitive-text). |
| `unreviewed_text` | The `facility_name`, `group_name`, `city` or `state`, or the `firm_name` of an `RCM` link, does not have the [form of a name](#practices-firms-and-places). This usually [stops the import](#when-validation-stops-the-import), but a [`Yes` can still be written](#a-yes-with-unreviewed-text). A prospect that is held as `sensitive_text` never gets this code. |
| `unverifiable_channel` | The phone or email is also listed for a practice with another name, city or state, or the prospect names no practice. Every prospect with that phone or email is held, because the export does not say whose it is. The Unicode and Punycode forms of an email domain count as the same. So do two emails that the parser stores as one, such as domains that differ only in a capital or final Greek sigma. |
| `held_namesake` | The prospect's RCM firm, or its practice without a city and state, has the practice name of a held prospect, and no prospect that is kept confirms that place. The held one may show that the name exists at two places. |
| `held_suppression` | Somebody else at the same practice has `Yes` in `do_not_contact`, but is held or is rejected by the resolver, for example for a malformed score. The import would not see that `Yes`, which closes every phone and email of the practice. An answer other than Yes, No or blank counts as a possible `Yes`, and a blank city or state as possibly the same place. A prospect is not held for this if it has no phone and email, or if the import accepts another `Yes` at its practice. Every other prospect also gets this code, without these exceptions, if [validation stops the import](#when-validation-stops-the-import). |
| `held_prospect` | A working row of a held prospect. |

The other codes only count. They hold nothing:

| Code | Meaning |
| --- | --- |
| `summary_pending_review` | The resolver accepts the prospect with a blank Sales Profile, because its `profile_summary` waits for [review](#sales-summaries). Counted once per ID, under `prospects`. |
| `specialty_pending_review` | The resolver accepts the prospect with a blank Specialty, because its `specialty` is not [known](#specialties). Counted once per ID, under `prospects`. |
| `source_pending_review` | The resolver accepts the prospect, but a `research_source` of it in `prospects.csv` or `sales_profiles.csv` is not a [reviewed source](#research-sources) and is left out. Counted once for each ID and value, under `prospects`. |
| `undated_outreach`, `unlinked_source` | A source row that somebody should look at. See [Review](#review). |
| `missing_key` | The row has no `prospect_id`. In `npi_quarantine.csv`, it has no NPI either. |
| `orphan_row` | The row matches no prospect. |
| `excluded_value:<column>` | A populated cell in a column that is left out. |
| `missing_value_label:<column>` | A [label](#missing-value-labels) that was read as blank. |

Everything else goes to the real parser and resolver unchanged, and they reject it: missing, duplicate and conflicting IDs, malformed values, and working IDs without a prospect.

### Suppression

A `Yes` in `do_not_contact` is never lost without a hold:

- **Only `prospects.csv` decides it.** The working list, profiles, firm links and quarantine can neither set nor clear it. It also stays if the prospect has blank fields.
- **Nothing in the output permits a send.** `rank`, `Did we reach out to them?` and `Do we know them?` never change Do Not Contact. Only the CRM's `contact_outreach_eligibility` view says who can be reached.
- **A conflict is never settled by guessing.** If the rows of one ID answer `Yes` and No, `Yes` and blank, or `Yes` and something unreadable, all of them are held as `suppression_conflict`. An answer other than Yes, No or blank counts as a possible `Yes`. A No and a blank are not such a conflict. The resolver rejects them as `conflicting_source_id`.
- **A possible `Yes` counts for every row that an ID or NPI joins to it**, also for a row that answers No. The join can pass through several rows of `prospects.csv` and `npi_quarantine.csv`: if one row of an ID has the `Yes` and another has the NPI, the `Yes` also counts for other IDs with that NPI. A blank ID or NPI joins nothing. So the `Yes` protects the colleagues at each practice that any of those rows names, as `held_suppression`.
- **An unreviewed practice in a conflict stops the import.** If joined rows disagree about a `Yes`, of one ID or of several, and one of them has a practice, city or state without the [right form](#practices-firms-and-places), nobody can be matched to it, so everybody else is held as `held_suppression`.

For a phone or email that the `Yes` shares:

| The other prospect is | Result |
| --- | --- |
| At the same practice, and the import accepts the `Yes` | Both are accepted, and the `Yes` closes the channels of the practice. |
| At the same practice, and the `Yes` is held or rejected | The other one is held as `held_suppression`. |
| At another practice or place | Both are held as `unverifiable_channel`. |

An RCM firm does not pass a `Yes` on to its other clients.

### Review

`convertProviderExports` returns a `review` list with the `file`, the `row` and the `codes` of each flagged row, never an ID or a cell value. The [evidence](#reconciliation-and-evidence) shows the same: the counts by file in `exceptions`, and the file, row and codes of each flagged row in `reconciliation`.

| Code | Meaning |
| --- | --- |
| `undated_outreach` | A row of `working_list.csv` has an answer to `Did we reach out to them?`, also if its prospect is held. Find the date, channel and outcome before you record it as an outreach. |
| `unlinked_source` | A row of `sales_profiles.csv` has a summary or a reviewed source, but its own source is not the whole Research Source of its prospect. The output no longer shows which source belongs to which summary, or that a summary has none. Look at the row before you use its summary. A row of a held prospect is not flagged. |

### Sales summaries

No `profile_summary` is copied to the output, whatever it says. The [screen](#sensitive-text) cannot recognize every sensitive sentence, so passing it does not approve a summary. A prospect that the resolver accepts keeps its other fields, gets a blank Sales Profile and counts as `summary_pending_review`. One that it rejects is not counted and gets no reference. A summary that the screen finds sensitive still holds the prospect and its working rows as `sensitive_text`, and gets no reference.

`convertProviderExports` returns one entry in `summaryPendingReview` for each flagged prospect. It is private, so the command does not print it. It has only:

- `prospectId`: the `prospect_id` to look up in the private `sales_profiles.csv`.
- `field`: always `profile_summary`.
- `digest`: the SHA-256 of the summary, with each run of spaces and line breaks as one space and none at the ends. If the ID has several summaries, it covers all of them, [combined](#combined-values).

The import does not trust a workbook either. `applyImport` and the database function `apply_import_batch` store a blank Sales Profile even if they are given one. The comparison after the import reports a stored profile as a mismatch, unless a [manual research edit](import-runbook.md#outcomes) of the profile overrides it. Only an approval record may supply a summary, and there is none yet.

### Specialties

A `specialty` is written only if it is in `KNOWN_SPECIALTIES` in `scripts/import/providerExportText.ts`. Upper and lower case, extra spaces and Unicode compatibility forms, such as full-width letters, make no difference, and the output keeps the spelling of the export.

Any other value is left blank. If the resolver accepts the prospect, it keeps its other fields and counts as `specialty_pending_review`. `convertProviderExports` returns a private reference to it in `specialtyPendingReview`, with the same three parts as a [summary's](#sales-summaries). Its `field` is always `specialty`, and its `prospectId` is in the private `prospects.csv`. The command does not print it. A specialty that the screen finds sensitive holds the prospect as `sensitive_text` instead, and gets no reference.

If the rows of one ID have different specialties and one is not known, blanking it could make the rows equal, so the ID is held as `multiple_facts`. That hold can also hold another prospect as `held_namesake`. If the import could read that one, [it stops](#when-validation-stops-the-import). Correct the specialties and convert again.

The list holds the specialties of the fixtures and the app, so a real one such as Neurology is flagged until somebody adds it.

### Practices, firms and places

These values decide which practice the import finds and which channels a `Yes` in `do_not_contact` closes. Blanking one could lose that `Yes`, so a value without the right form holds the prospect as `unreviewed_text`, and the private `held` list has its row. The checks are in `scripts/import/providerExportText.ts`:

- `facility_name`, `group_name` and `firm_name` have at most 8 words and 80 characters, and only letters, digits, spaces and `& ' ’ . , - / ( )`. One word is `firm` or in `ENTITY_WORDS`, such as Clinic or Partners.
- `city` has at most 4 words and 40 characters, and only letters, spaces and `. ' ’ -`.
- None of these has a word in `SENTENCE_WORDS`, such as `her`, `was` or `after`.
- `state` is a US state or territory code of exactly two letters.

How a value is read:

- Letters and digits of any alphabet count, and so do combining accents. Upper and lower case, and Unicode compatibility forms such as full-width letters, count the same.
- The limits on characters and length hold for the value as it is in the export and for its Unicode NFKC form. So a symbol such as `™` fails, although its NFKC form is two letters.
- Words are read from the NFKC form. Every character that is not a letter, digit or accent ends a word, with two exceptions. An apostrophe does not, so `it's` is read as `its`. Neither does a period between single letters or digits, so `P.L.L.C.` is one word and `St.Mary` is two.
- The output keeps the spelling of the export, with each run of spaces as one space and none at the ends.

The checks cannot tell every name from a phrase:

- A short phrase without a word in `SENTENCE_WORDS` can pass, such as `Call Synthetic Clinic`. Check the practices, firms and cities in a preview.
- A real name can be held, such as `Testville Dermatology`, which has no organization word, or `Synthetic Alder DO PLLC`, because `do` is in `SENTENCE_WORDS`. So is a state that is spelled out. Correct the export, or add the organization word to `ENTITY_WORDS`. A word there also holds a prospect whose [person name](#names) has it.

#### When validation stops the import

If the import could read a prospect that is held only because of [two specialties](#specialties) of one ID or an unreviewed practice, firm or place, every other prospect is held as `held_suppression`, and the import stops with `no_accepted_rows`. This also covers the `held_namesake` of such a prospect. Any of them can protect somebody else, not only one with a `Yes` in `do_not_contact`:

- It can have the phone or email of the practice that the `Yes` of a colleague closes.
- The CRM can already restrict the person. The import would then link them to the practice, which closes its channels. The export does not show this, so no such prospect is safe to leave out.

The import could read a prospect if the resolver accepts it in an empty CRM, or rejects it only as `duplicate_row` or `ambiguous_rcm_firm`, because a company already in the CRM can settle which firm it is. One that it rejects for another reason, such as a malformed score, does not stop the import. Correct the row and convert again.

#### A Yes with unreviewed text

A prospect with a `Yes` in `do_not_contact` does not stop the import if its unreviewed text is not needed to find its practice:

| The `Yes` row | `master.csv` has |
| --- | --- |
| Names no practice, and its city or state is unreviewed | Its ID, name, NPI and `Yes` |
| Has a reviewed practice, city and state, and only its RCM firm is unreviewed | The same, and its practice name, city, state, phone and email |
| Names a practice, and the name, city or state is unreviewed | Nothing. The import stops. |

The last row stops because the CRM can have the practice under that same text. Without the text, the import would restrict the person but not link them to the practice, and its channels would stay open.

A `Yes` that is written this way is still held as `unreviewed_text`, its working rows are still held as `held_prospect`, and it is not counted as pending review. Everybody else is imported as if the text were reviewed, so a contact that only the CRM restricts is still linked to its practice. The import still stops if:

- validation also costs it another prospect that it could read, or
- the resolver does not accept both this `Yes` and another `Yes` that needs no change.

The second rule is checked twice. The conversion checks it against an empty CRM. So another `Yes` with a malformed ID does not count, and neither does one whose RCM firm only a company in the CRM can settle. The preview and the import check it again against the real CRM, which can reject a `Yes` that the conversion accepted, for example because its ID belongs to another NPI. For this, `master.csv` gets one more column, `Unreviewed Text Removed`, with `Yes` in each row that is written this way. Other conversions do not have the column. The preview lists such a row in `issues` as `unreviewed_text_removed`. If the rule fails there, every prospect is rejected, as `quarantined_prospect` if it has no other reason, and the import stops with `no_accepted_rows`.

Correct the row and convert again before you import, because a corrected export cannot be applied over an earlier batch.

### Names

Three lists in `scripts/import/providerExportText.ts` name the words that hold a prospect:

- `NAME_AFFIXES` holds common titles, generational suffixes, and US clinical and academic credentials, such as MD, RN, NP, PA and PharmD.
- `NAME_PLACEHOLDERS` holds words such as Unknown, Pending and Provider.
- `ENTITY_WORDS` holds words of an organization, such as LLC, Clinic and Associates. A specialty, such as Radiology, counts too.

Upper and lower case count the same, and one part of a hyphenated word is enough, as in `PA-C`.

- The lists are not complete. A word that is not on them is read as a name, so check the names in a preview for others.
- A family name that is spelled like a listed word, such as Do, is held too. Null and Na are held only when the whole name is a [label](#missing-value-labels).
- `MA` and `BA` count only in capitals, because Ma and Ba are also family names.

### Sensitive text

The screen reads every cell that would be written, in all five files, before and after line breaks are removed and with its links decoded, except [split links](#split-links). A sensitive cell in any row of an ID holds the prospect. If an ID has several summaries or several sources, the screen also reads them together, and each two of them in both orders, so `On Tuesday` in one row and `someone wrote:` in another hold it. The sources can be in any rows of the ID in `prospects.csv` and `sales_profiles.csv`. Values that are the [same](#combined-values), such as two that differ only in upper and lower case, are not read as a pair. A sensitive working row without a prospect is held alone. A cell is held if any of these is true:

- `findTextReasons` in `supabase/functions/_shared/salesPrivacy.ts` finds something. `save_prospect` uses the same rules.
- A label before `:`, `=` or `#` names a patient or dispute field, such as `Patient First Name:`. A business label such as `Dispute volume:` is held too. The colon in `https://` does not make a label of the text before it. Inside a link, the label includes the path, so `/idr/report?page=2` is held.
- A link fails the link check of a sales summary, for example because it has an access token. There are two exceptions to that check. An `http:` link is checked as if it were `https:`, and any website is allowed, not only the approved hosts. So a link that passes here can still be rejected as the `source_url` of a sales summary. A link in a `research_source` must also be on a [reviewed host](#research-sources), and the output drops its query and fragment.
- A link has an encoded character that cannot be read, such as `%E9`, a broken code beside a good one, or an HTML code such as `&#32;`. Links are decoded until no code is left, up to 10 times.
- The cell mentions a patient and, anywhere else in it, a name, initials, alias, identity or birth date. Word order and prepositions make no difference.
- The cell mentions a patient and has a phrase that introduces an alias, such as `known as`, `goes by`, `referred to as` or `call her`. The verb can have any form, and other words can stand between its parts, as in `known to us as`, but both parts must be in one sentence.
- The cell has a verb such as address, list, record, register or sign with `as` or `under`, and a patient in the same sentence. All word orders count, as in `registered the patient under`, `the patient was listed as` and `Under ..., the patient signs`. `patients` without a word such as `the` before it counts only in the first two orders, so `Listed as accepting new patients` is not held. One inpatient or outpatient counts like one patient. Business wording such as `patient volume` or `patient reviews` does not count unless `patient` comes before the verb. In the other orders, a place or job such as `outpatient surgical center` or `outpatient surgeon` does not count either.
- The cell has `patient's` and an address or phone.

Names of a business, such as `brand name`, do not count as a patient's name, unless a patient follows in the same clause. Other wording can be held without need: `Named top doctor; high patient satisfaction`, `Known for patient care as well as speed` and `Address patient needs as they arise` are examples. Reword it in the export and convert again.

#### Split links

A link is split if it runs straight into a line break, a tab or any other space than the plain one, or if it has a control or invisible character in it. The rest of it may be after the break, so neither the link nor a part of it is parsed or decoded. `https://research.example.invalid/report/7` at the end of a line counts as split too. A whole link in the same cell is still parsed and decoded.

The screen reads a split link as text. It replaces only the codes that a normal encoder writes for a space, a line break, punctuation or an accented Latin letter, such as `%20`, `%2C`, `%7E`, `%E2%80%A6` and `%C3%A9`, also if they are encoded more than once. Then it applies the rules above, with the same query keys as for a whole link. So `?year=2024` passes, and `?token=` and `?subject=` hold the cell.

A few split links hold the cell as `sensitive_text` even if the same whole link passes, because only the parser or decoder could clear them:

- a host name that is not plain letters, digits, dots and single hyphens, or whose last part starts with a digit.
- any other code. A normal encoder never writes one for a plain letter, a digit, `-`, `.` or `_`, so `%61` or `%5F` can hide a word, an access key or a path part. A code for a letter of another alphabet or a rare symbol such as `™` holds the cell too.
- a backslash, or a path part `.` or `..` before the end of the link.
- an invisible character inside `ical`, `embed` or a query key that gives access, such as `token`.
- a Gmail search for a mail field, or the title of a Google Calendar template.

Put such a link on one line with a space after it and convert again. Any other split link in a `research_source` is left out and [flagged](#sources-that-wait-for-review).

### Research sources

A `research_source` is a link, a short name or both. `readSourceReference` in `scripts/import/providerExportText.ts` checks the cell as it is in the export, in this order:

1. Spaces at the ends are ignored. A value with a line break, tab, control or invisible character, any other space than the plain one, or two spaces in a row fails before anything in it is read. Its parts are never joined.
2. The value gets Unicode NFKC form, so full-width characters count as the plain ones.
3. Each link is decoded until no code is left, up to 10 times. It fails if a code cannot be read, if the decoded link has a space or invisible character, or if the [screen](#sensitive-text) finds the link or its decoded form sensitive. A plus counts as a space after `?` or `#`, but not in the path. The query and fragment are checked too, although they are never written.
4. The link's host and decoded path must match an entry in `SOURCE_LINKS`. A port, a user name or an encoded `?` in the path does not match.
5. The rest of the value is the name, which must pass the rules below.

The output has each link as its scheme, host and decoded path. `/report/7?page=2` becomes `/report/7`, and `/report/A%2BB` becomes `/report/A+B`.

`SOURCE_LINKS` has only the fictional host of the fixtures, so **every link in a real export is left out and flagged** until a reviewed change adds its host. To add one, give the exact host and a path pattern that matches the whole path and only report IDs. Do not allow hyphens, or pluses between longer words, unless the publisher needs them, because they can join a note. Put a space after a link, because punctuation there counts as part of it.

The name can have at most 80 characters, without its links. It is split at commas, semicolons, brackets, spaced dashes and sentences, and each part must be one of these:

- a date, a website in `SOURCE_WEBSITES`, such as `directory.example.com`, or one or more sources in `KNOWN_SOURCES`, such as NPPES.
- `Google` or `Google Maps`, alone or with one word in `LAST_RECORDS`, such as `Google Maps listing`.
- a name that starts with an entry in `ORIGINS`, a known source or a state board or department, and ends with a word in `LAST_RECORDS` or `BODIES` or an agency such as Board of Medicine. Between them it has only entries in `DESCRIPTIONS`, joined by nothing, `of`, `and` or `&`.

A word that can also be a verb, such as open, use, report or license, counts only in a phrase that `DESCRIPTIONS` lists, such as `public use`, or, for a few such as license, right before the last word, as in `license lookup`. `State` counts only after a place or before a board or department. So `State license listing` fails, and `Fixture state license lookup` does not.

One word that is not on the lists fails the source, whatever it means. So a real publisher that nobody has reviewed fails too, such as `Acme provider directory`. Add its words to the lists in `scripts/import/providerExportText.ts`. Never add a word that can be a verb on its own. Add the phrase it belongs to. `synthetic` and `fixture` are there for the fictional exports.

#### Sources that wait for review

A source fails as a whole, also if only one part of it does, and is left out of Research Source. The prospect keeps its other fields and its [other sources](#combined-values) from either file, or a blank Research Source if it has none. It counts as `source_pending_review` if the resolver accepts it. A prospect that is held for any reason, such as `sensitive_text` in this or another cell, stays held with its working rows and gets no reference.

`convertProviderExports` returns one entry in `sourcePendingReview` for each accepted ID and failed value. It is private, so the command does not print it. It has only:

- `prospectId`: the `prospect_id` to look up in the private `prospects.csv` and `sales_profiles.csv`.
- `field`: always `research_source`.
- `digest`: the SHA-256 of the cell exactly as it is in the export, spaces and line breaks included, with every line break as LF.

## Reconciliation and evidence

The evidence has only these fields:

- `mappingVersion` and `canonicalVersion`.
- `digests`: the SHA-256 of each input and output file.
- `exceptions`: how often the converter used each [code](#exceptions), by source file.
- `counts`: the resolver's own result for the converted files, by reason. The [runbook](import-runbook.md#exceptions) explains each reason.
- `reconciliation`: one entry for each row that is not blank in the five files, with its `file`, `row`, `outcome` and `codes`. The `row` is the record's number in the file, with the header as 1.

| Outcome | Meaning |
| --- | --- |
| `accepted` | The resolver accepts the row, or the prospect of a profile or firm link. A value of it can still be left out, as its codes or the `*_pending_review` counts show. |
| `rejected` | The resolver rejects it, and the codes have its reasons. If rows of one ID are equal, one is accepted and each other is a `duplicate_row`. |
| `held` | The converter holds the row or its prospect. A matched row of `npi_quarantine.csv` is `held` as `quarantined`. |
| `unmatched` | The row has no key or matches no prospect, and is not held. |

The codes are the converter's and the resolver's. The three `*_pending_review` codes do not count rows, so they are only in `exceptions`. `summary_pending_review` and `specialty_pending_review` count each ID once. `source_pending_review` counts each different failed value of an ID, so one ID with three of them counts as 3. A `Yes` that is [written without its unreviewed text](#a-yes-with-unreviewed-text) is `accepted` with the code `unreviewed_text`.

To keep the evidence apart from the private files, give a third argument. The command then prints nothing:

```sh
node scripts/import/providerExports.ts <inputDir> <outputDir> <evidenceFile>
```

The file must be new, its directory must exist, and it must not be in the input or output directory. The command also finds these directories through a link, a bind mount or another letter case of their name. Only its owner can read it. If you redirect the printed evidence instead, the command cannot check where it goes.

## Limits

- The privacy screen cannot recognize every sensitive sentence. A patient's name without a word such as name, as in `Patient Synthetic Alder`, or without the word patient is not found. Neither is an alias without one of the listed phrases, as in `The patient uses Alder`, or a note in a link whose words are joined by other characters than spaces, such as hyphens, or pluses in a path. A report ID that is itself one word of a note, such as a name in `/report/Alder`, passes as a source. Read the sources in a preview before an import. Such a sentence in a `profile_summary` is not written, but it does not hold the prospect.

- The resolver cannot see a held prospect. `held_namesake` and `held_suppression` hold what depends on one, so settle the held rows and convert again to release it.
- `held_suppression` checks the resolver's result against an empty CRM. A `Yes` on a row that is rejected only because of records already in the CRM is not covered, so settle those rejections in the preview before an import.
- A row with the right number of cells in the wrong order cannot be detected.
- `unverifiable_channel` also holds every prospect of a health system that lists one central number for several practices. Correct the export and convert again to release them.
- A phone without an area code, or with an extension, does not match the same phone written without that difference.
- A direct phone or email needs a source column that says so, and the exports have none.
- The screen reads several summaries together in code unit order and two at a time. A sensitive sentence that is split over three or more rows in another order is not found. No summary is written in any case.
- Combining RCM firms is a later step of this work.
