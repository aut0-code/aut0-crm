# Provider export mapping

How to turn the five read-only provider research exports into the `master.csv` and `working.csv` that the one-time import reads (P2 and P8 in [product.md](product.md), and the [import runbook](import-runbook.md)).

The conversion is offline. It reads five CSV files, writes two and has no database or network access. It converts what the canonical format can hold and flags the rest. It never guesses.

## Run it

Use Node 24 and the committed lockfile. The first argument holds the exports, the second receives the output:

```sh
node scripts/import/providerExports.ts scripts/import/fixtures/provider-exports "$(mktemp -d)"
```

This converts the fictional fixtures. **With real exports, both directories are private.** Keep them outside the repository, and never put a value from them in a ticket, log or commit.

The command converts the exports, then runs the result through the import's real parser and resolver, against an empty CRM. It prints JSON with the mapping versions, SHA-256 digests and counts, without IDs or cell values:

- `exceptions` counts what the converter flagged in each source file.
- `counts` is the resolver's own result for the converted files, by reason. The [runbook](import-runbook.md#exceptions) explains each reason.

`convertProviderExports` returns the same, plus the accepted IDs, the working priorities, the source row of every held prospect and a private reference to every [summary](#sales-summaries) and [specialty](#specialties) that waits for review.

Equivalent exports give byte-identical output. The order of rows and columns, LF or CRLF line endings and spaces around a value make no difference.

## Columns

This is version 1 of the mapping, `PROVIDER_EXPORT_MAPPING` in `scripts/import/providerExports.ts`. Every column must be present under exactly this name. A change here needs a new version.

| File | Column | Becomes | Decision |
| --- | --- | --- | --- |
| all five | `prospect_id` | Prospect ID | The stable ID, and the only key between the files. |
| `prospects.csv` | `npi` | NPI | Blank means unknown. |
| | `provider_name` | First Name, Last Name | Only a plain given name and family name, in that order. A [placeholder or an organization](#names) is not a person. |
| | `facility_name`, `group_name` | Practice Name | Either one, or both if they agree. Only an [organization name](#practices-firms-and-places). A [missing-value label](#missing-value-labels) counts as blank. |
| | `city`, `state` | Practice City, Practice State | Only a [place name and a US state or territory code](#practices-firms-and-places). A [missing-value label](#missing-value-labels) counts as blank. |
| | `specialty` | Specialty | Only a [known specialty](#specialties). Any other is left blank and waits for review. |
| | `lead_score` | Research Score | A number, checked by the parser. |
| | `do_not_contact` | Do Not Contact | Yes or No. Blank means unknown, not No. |
| | `phone`, `email` | Practice Phone, Practice Email | The export does not say whom they reach, so they never count as direct. |
| | `research_source` | Research Source | Only a [reviewed source](#research-sources). |
| | `notes` | *left out* | Unreviewed text can hold case details. |
| `working_list.csv` | `rank` | Working Priority | A number, checked by the parser. |
| | `Do we know them?` | Known Relationship | Yes or No. Blank means unknown, not No. |
| | `Did we reach out to them?` | *left out* | It has no date, channel or outcome. |
| `sales_profiles.csv` | `profile_summary` | Sales Profile, *always blank* | Read, screened and compared, but [never written](#sales-summaries). |
| | `research_source` | *left out* | Research Source describes the prospect row. |
| `prospect_firm_links.csv` | `firm_name` | RCM Firm | Only an [organization name](#practices-firms-and-places). |
| | `relationship_type` | *checked* | Must be `RCM`. Never written. |
| `npi_quarantine.csv` | `npi` | *matched* | Finds the prospect by NPI, by its digits only. |
| | `quarantine_reason` | *left out* | Free text about an identity problem. |

Practice Zip, Direct Email, Direct Phone and the three Last Outreach columns have no source, so they stay blank.

### Missing-value labels

Text such as `Not Provided`, `N/A`, `Unknown`, `Private Practice` or `-` names nothing. In `prospect_id`, `provider_name`, `facility_name`, `group_name`, `city`, `state` and `firm_name` it counts as blank, so two prospects never share a practice, a firm or an ID called `Unknown`. The usual rules for a blank value then apply.

A value is a label only if both of these are true, by the word lists in `scripts/import/providerExportText.ts`:

- Every word is in `LABEL_WORDS`, so `Unknown Creek Clinic` is kept.
- It says that the value is missing. It is a single word, holds one of `MISSING_WORDS`, ends in one of `MISSING_LAST_WORDS`, or names only an arrangement, such as `Private Practice`. So `N/A (Not Provided)` is a label, and `First State Clinic` is kept.

The lists are not complete, so check the practices in a preview for others. A US state or territory code in `state` is never a label, so `ID` stays Idaho.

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
| `output_exists` | The output directory holds an earlier result. Use an empty one. |

## Exceptions

A held prospect is in neither output file, except for a [`Yes` that a text check holds](#practices-firms-and-places), and neither are its working rows. If an ID has several rows, a hold on one holds them all.

| Code | Meaning |
| --- | --- |
| `ambiguous_name` | The name is not two plain words, or one is a [title, credential, placeholder or organization word](#names). |
| `ambiguous_practice` | `facility_name` and `group_name` differ. |
| `multiple_facts` | One ID has different profiles, RCM firms or answers to `Do we know them?`, or its rows have different specialties and one of them is not [known](#specialties). Profiles that differ only in upper and lower case are the same, except in a word with a digit, `/`, `_` or `=`, because the case of a link or document ID can matter. |
| `unrepresentable_link` | A firm link is not `RCM`, or names no firm. |
| `quarantined` | The ID or the NPI is in `npi_quarantine.csv`. |
| `shared_npi` | Two IDs claim one NPI. |
| `sensitive_text` | A cell that would be written looks like patient or dispute details, raw mail, an attachment or unrelated mail. See [Sensitive text](#sensitive-text). |
| `unreviewed_source` | The `research_source` in `prospects.csv` is not a [reviewed source](#research-sources). |
| `unreviewed_text` | The `facility_name`, `group_name`, `city`, `state` or `firm_name` does not have the [form of a name](#practices-firms-and-places). |
| `unverifiable_channel` | The phone or email is also listed for a practice with another name, city or state, or the prospect names no practice. Every prospect with that phone or email is held, because the export does not say whose it is. The Unicode and Punycode forms of an email domain count as the same. So do two emails that the parser stores as one, such as domains that differ only in a capital or final Greek sigma. |
| `held_namesake` | The prospect's RCM firm, or its practice without a city and state, has the practice name of a held prospect, and no prospect that is kept confirms that place. The held one may show that the name exists at two places. |
| `held_suppression` | Somebody else at the same practice has `Yes` in `do_not_contact`, but is held or is rejected by the resolver, for example for a malformed score. The import would not see that `Yes`, which closes every phone and email of the practice. An answer other than Yes, No or blank counts as a possible `Yes`, a blank or unreviewed city or state as possibly the same place, and an unreviewed practice name as possibly any practice. A prospect is not held for this if it has no phone and email, or if the import accepts another `Yes` at its practice. Neither exception applies, and every prospect without a `Yes` is held, if a [text check](#practices-firms-and-places) costs the import a `Yes`. Those with a `Yes` are held too if that [stops the import](#practices-firms-and-places). |
| `held_prospect` | A working row of a held prospect. |

The other codes only count. They hold nothing:

| Code | Meaning |
| --- | --- |
| `summary_pending_review` | The resolver accepts the prospect with a blank Sales Profile, because its `profile_summary` waits for [review](#sales-summaries). Counted once per ID, under `prospects`. |
| `specialty_pending_review` | The resolver accepts the prospect with a blank Specialty, because its `specialty` is not [known](#specialties). Counted once per ID, under `prospects`. |
| `missing_key` | The row has no `prospect_id`. In `npi_quarantine.csv`, it has no NPI either. |
| `orphan_row` | The row matches no prospect. |
| `excluded_value:<column>` | A populated cell in a column that is left out. |
| `missing_value_label:<column>` | A [label](#missing-value-labels) that was read as blank. |

Everything else goes to the real parser and resolver unchanged, and they reject it: missing, duplicate and conflicting IDs, malformed values, and working IDs without a prospect.

### Sales summaries

No `profile_summary` is copied to the output, whatever it says. The [screen](#sensitive-text) cannot recognize every sensitive sentence, so passing it does not approve a summary. A prospect that the resolver accepts keeps its other fields, gets a blank Sales Profile and counts as `summary_pending_review`. One that it rejects is not counted and gets no reference. A summary that the screen finds sensitive still holds the prospect and its working rows as `sensitive_text`, and gets no reference.

`convertProviderExports` returns one entry in `summaryPendingReview` for each flagged prospect. It is private, so the command does not print it. It has only:

- `prospectId`: the `prospect_id` to look up in the private `sales_profiles.csv`.
- `field`: always `profile_summary`.
- `digest`: the SHA-256 of the value, with each run of spaces and line breaks as one space and none at the ends. If the summaries of one ID differ only in case, it covers the first in code unit order.

The import does not trust a workbook either. `applyImport` and the database function `apply_import_batch` store a blank Sales Profile even if they are given one. The comparison after the import reports a stored profile as a mismatch, unless a [manual research edit](import-runbook.md#outcomes) of the profile overrides it. Only an approval record may supply a summary, and there is none yet.

### Specialties

A `specialty` is written only if it is in `KNOWN_SPECIALTIES` in `scripts/import/providerExportText.ts`. Upper and lower case, extra spaces and Unicode compatibility forms, such as full-width letters, make no difference, and the output keeps the spelling of the export.

Any other value is left blank. If the resolver accepts the prospect, it keeps its other fields and counts as `specialty_pending_review`. `convertProviderExports` returns a private reference to it in `specialtyPendingReview`, with the same three parts as a [summary's](#sales-summaries). Its `field` is always `specialty`, and its `prospectId` is in the private `prospects.csv`. The command does not print it. A specialty that the screen finds sensitive holds the prospect as `sensitive_text` instead, and gets no reference.

The list holds the specialties of the fixtures and the app, so a real one such as Neurology is flagged until somebody adds it.

### Practices, firms and places

These values decide which practice the import finds, whose phone it is and which channels a `Yes` in `do_not_contact` closes. Blanking one could lose that `Yes`, so a value without the right form holds the prospect as `unreviewed_text`, and the private `held` list has its row.

The CRM can link a person to another practice than the export does, and a `Yes` closes that one too. The converter cannot see the CRM. So if these checks or the [specialty](#specialties) check keep a `Yes` from the import, every prospect without a `Yes` is held as `held_suppression`, and the import still gets the `Yes`:

- The held row is written to `master.csv` with only its ID, name, NPI and `Yes`, so the person is restricted and the channels of their CRM practices close. If its practice, city and state have the right form, they and its phone and email are written too. This is the one case in which a held prospect is in an output file.
- Nothing is written, and the import stops with `no_accepted_rows`, if the practice name has the wrong form, if the city or state has and the row has a phone or email, or if the import accepts no other `Yes`. Without the unreviewed text, the first two could leave a practice or channel open that the `Yes` closes.

Correct the row and convert again before an import, because a corrected export cannot be applied over an earlier batch. The checks are in `scripts/import/providerExportText.ts`:

- `facility_name`, `group_name` and `firm_name` have at most 8 words and 80 characters, and only letters, digits, spaces and `& ' . , - / ( )`. One word is `firm` or in `ENTITY_WORDS`, such as Clinic or Partners.
- `city` has at most 4 words and 40 characters, and only letters, spaces and `. ' -`.
- Neither has a word in `SENTENCE_WORDS`, such as `her`, `was` or `after`.
- `state` is a two-letter US state or territory code.

Upper and lower case count the same. The checks cannot tell every name from a phrase:

- A short phrase without a listed word can pass, such as `Call Synthetic Clinic`. Check the practices and cities in a preview.
- A real practice without an organization word, such as `Testville Dermatology`, or a state that is spelled out is held. Correct the export, or add the word to the list.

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

The screen reads every cell that would be written, in all five files, before and after line breaks are removed and with its links decoded. A sensitive cell in any row of an ID holds the prospect. A sensitive working row without a prospect is held alone. A cell is held if any of these is true:

- `findTextReasons` in `supabase/functions/_shared/salesPrivacy.ts` finds something. `save_prospect` uses the same rules.
- A label before `:`, `=` or `#` names a patient or dispute field, such as `Patient First Name:`. A business label such as `Dispute volume:` is held too. The colon in `https://` does not make a label of the text before it. Inside a link, the label includes the path, so `/idr/report?page=2` is held.
- A link fails the link check of a sales summary, for example because it has an access token. There are two exceptions to that check. An `http:` link is checked as if it were `https:`, and any website is allowed, not only the approved hosts. So a link that passes here can still be rejected as the `source_url` of a sales summary. The output keeps the link as it is in the export.
- A link has an encoded character that cannot be read, such as `%E9`, a broken code beside a good one, or an HTML code such as `&#32;`. Links are decoded until no code is left, up to 10 times.
- The cell mentions a patient and, anywhere else in it, a name, initials, alias, identity or birth date. Word order and prepositions make no difference.
- The cell mentions a patient and has a phrase that introduces an alias, such as `known as`, `goes by`, `referred to as` or `call her`. The verb can have any form, and other words can stand between its parts, as in `known to us as`, but both parts must be in one sentence.
- The cell has a verb such as address, list, record, register or sign with `as` or `under`, and a patient in the same sentence. All word orders count, as in `registered the patient under`, `the patient was listed as` and `Under ..., the patient signs`. `patients` without a word such as `the` before it counts only in the first two orders, so `Listed as accepting new patients` is not held. One inpatient or outpatient counts like one patient. Business wording such as `patient volume` or `patient reviews` does not count unless `patient` comes before the verb. In the other orders, a place or job such as `outpatient surgical center` or `outpatient surgeon` does not count either.
- The cell has `patient's` and an address or phone.

Names of a business, such as `brand name`, do not count as a patient's name, unless a patient follows in the same clause. Other wording can be held without need: `Named top doctor; high patient satisfaction`, `Known for patient care as well as speed` and `Address patient needs as they arise` are examples. Reword it in the export and convert again.

### Research sources

A `research_source` is a link, a short name or both. The name can have at most 80 characters. Links are taken out before the count, so a long report link is fine. A link cannot have encoded spaces or invisible characters. A plus counts as an encoded space after `?` or `#`, but not in the path, so `/report/A+B` is fine. The name is split at commas, semicolons, brackets, spaced dashes and sentences, and each part must be one of these:

- a date, a website such as `directory.example.com`, or one or more sources in `KNOWN_SOURCES`, such as NPPES.
- `Google` or `Google Maps`, alone or with one word in `LAST_RECORDS`, such as `Google Maps listing`.
- a name that starts with an entry in `ORIGINS`, a known source or a state board or department, and ends with a word in `LAST_RECORDS` or `BODIES` or an agency such as Board of Medicine. Between them it has only entries in `DESCRIPTIONS`, joined by nothing, `of`, `and` or `&`.

A word that can also be a verb, such as open, use, report or license, counts only in a phrase that `DESCRIPTIONS` lists, such as `public use`, or, for a few such as license, right before the last word, as in `license lookup`. `State` counts only after a place or before a board or department. So `State license listing` is held, and `Fixture state license lookup` is not.

One word that is not on the lists holds the prospect, whatever it means. So a real publisher that nobody has reviewed is held too, such as `Acme provider directory`. Use its link, or add its words to the lists in `scripts/import/providerExportText.ts`. Never add a word that can be a verb on its own. Add the phrase it belongs to. `synthetic` and `fixture` are there for the fictional exports.

## Limits

- The privacy screen cannot recognize every sensitive sentence. A patient's name without a word such as name, as in `Patient Synthetic Alder`, or without the word patient is not found. Neither is an alias without one of the listed phrases, as in `The patient uses Alder`, or a note in a link whose words are joined by other characters than spaces, such as hyphens, or pluses in a path. Read the sources in a preview before an import. Such a sentence in a `profile_summary` is not written, but it does not hold the prospect.

- The resolver cannot see a held prospect. `held_namesake` and `held_suppression` hold what depends on one, so settle the held rows and convert again to release it.
- `held_suppression` checks the resolver's result against an empty CRM. A `Yes` on a row that is rejected only because of records already in the CRM is not covered, so settle those rejections in the preview before an import. Nor is a `Yes` whose city or state does not have the right form, if the CRM has that practice under the same spelling but does not link the person to it. Nor is a `Yes` that is held for another reason than a text check, of a person whom the CRM already links to a practice other than the one in the export.
- A row with the right number of cells in the wrong order cannot be detected.
- `unverifiable_channel` also holds every prospect of a health system that lists one central number for several practices. Correct the export and convert again to release them.
- A phone without an area code, or with an extension, does not match the same phone written without that difference.
- A direct phone or email needs a source column that says so, and the exports have none.
- Combining several facts, reconciliation by source row and suppression across files are later steps of this work.
