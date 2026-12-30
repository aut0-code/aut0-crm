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

`convertProviderExports` returns the same, plus the accepted IDs, the working priorities and the source row of every held prospect and every fact to [review](#review).

Equivalent exports give byte-identical output. The order of rows and columns, LF or CRLF line endings and spaces around a value make no difference.

## Columns

This is version 2 of the mapping, `PROVIDER_EXPORT_MAPPING` in `scripts/import/providerExports.ts`. Every column must be present under exactly this name. A change here needs a new version.

| File | Column | Becomes | Decision |
| --- | --- | --- | --- |
| all five | `prospect_id` | Prospect ID | The stable ID, and the only key between the files. |
| `prospects.csv` | `npi` | NPI | Blank means unknown. |
| | `provider_name` | First Name, Last Name | Only a plain given name and family name, in that order. A [placeholder or an organization](#names) is not a person. |
| | `facility_name`, `group_name` | Practice Name | Either one, or both if they agree. A [missing-value label](#missing-value-labels) counts as blank. |
| | `city`, `state` | Practice City, Practice State | A [missing-value label](#missing-value-labels) counts as blank. |
| | `specialty` | Specialty | |
| | `lead_score` | Research Score | |
| | `do_not_contact` | Do Not Contact | Yes or No. Blank means unknown, not No. |
| | `phone`, `email` | Practice Phone, Practice Email | The export does not say whom they reach, so they never count as direct. |
| | `research_source` | Research Source | Only a [short name or link](#sensitive-text). |
| | `notes` | *left out* | Unreviewed text can hold case details. |
| `working_list.csv` | `rank` | Working Priority | |
| | `Do we know them?` | Known Relationship | Yes or No. Blank means unknown, not No. |
| | `Did we reach out to them?` | *review* | It has no date, channel or outcome, so it cannot become a Last Outreach. Each answer is flagged for [review](#review). |
| `sales_profiles.csv` | `profile_summary` | Sales Profile | Different profiles of one ID are [combined](#combined-values). |
| | `research_source` | Research Source | [Combined](#combined-values) with the source of the prospect row. |
| `prospect_firm_links.csv` | `firm_name` | RCM Firm | |
| | `relationship_type` | *checked* | Must be `RCM`. |
| `npi_quarantine.csv` | `npi` | *matched* | Finds the prospect by NPI, by its digits only. |
| | `quarantine_reason` | *left out* | Free text about an identity problem. |

Practice Zip, Direct Email, Direct Phone and the three Last Outreach columns have no source, so they stay blank.

### Combined values

One ID can have several profiles from several sources. Sales Profile and Research Source hold every different value, sorted and joined with ` | `. A value that differs only in upper and lower case is written once, but a word with a digit, `/`, `_` or `=` is compared exactly, because the case of a link or document ID can matter. Nothing is cut: a Sales Profile over 500 characters, the limit in the CRM, holds the prospect.

The result cannot say which source belongs to which profile. Unless a profile's own source is the only one, its row is flagged for [review](#review).

Every other column takes one value for each ID. Two different ones hold the prospect, or the resolver rejects its rows as conflicting.

### Missing-value labels

Text such as `Not Provided`, `N/A`, `Unknown`, `Private Practice` or `-` names nothing. In `prospect_id`, `provider_name`, `facility_name`, `group_name`, `city`, `state` and `firm_name` it counts as blank, so two prospects never share a practice, a firm or an ID called `Unknown`. The usual rules for a blank value then apply. A value counts only if every word is in `MISSING_VALUE_WORDS` in `scripts/import/providerExportText.ts`, so `Unknown Creek Clinic` is kept. A US state or territory code in `state` is never a label, so `ID` stays Idaho.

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

A held prospect is in neither output file, and neither are its working rows. If an ID has several rows, a hold on one holds them all.

| Code | Meaning |
| --- | --- |
| `ambiguous_name` | The name is not two plain words, or one is a [title, credential, placeholder or organization word](#names). |
| `ambiguous_practice` | `facility_name` and `group_name` differ. |
| `multiple_facts` | One ID has different RCM firms or answers to `Do we know them?`. |
| `unrepresentable_link` | A firm link is not `RCM`, or names no firm. |
| `quarantined` | The ID or the NPI is in `npi_quarantine.csv`. |
| `shared_npi` | Two IDs claim one NPI. |
| `profile_too_long` | The Sales Profile is over 500 characters. |
| `sensitive_text` | A cell or combined value that would be written looks like patient or dispute details, raw mail, an attachment or unrelated mail. See [Sensitive text](#sensitive-text). |
| `unreviewed_source` | A `research_source` is not a short name or a link. See [Sensitive text](#sensitive-text). |
| `unverifiable_channel` | The phone or email is also listed for a practice with another name, city or state, or the prospect names no practice. Every prospect with that phone or email is held, because the export does not say whose it is. The Unicode and Punycode forms of an email domain count as the same. |
| `held_namesake` | The prospect's RCM firm, or its practice without a city and state, has the practice name of a held prospect, and no prospect that is kept confirms that place. The held one may show that the name exists at two places. |
| `held_prospect` | A working row of a held prospect. |

The other codes only count. They hold nothing:

| Code | Meaning |
| --- | --- |
| `missing_key` | The row has no `prospect_id`. In `npi_quarantine.csv`, it has no NPI either. |
| `orphan_row` | The row matches no prospect. |
| `excluded_value:<column>` | A populated cell in a column that is left out. |
| `missing_value_label:<column>` | A [label](#missing-value-labels) that was read as blank. |

### Review

A review code holds nothing. `review` in the result lists the file, row and code, and never the answer.

| Code | Meaning |
| --- | --- |
| `undated_outreach` | `Did we reach out to them?` has an answer, Yes, No or other. The working row and its rank are kept and the Last Outreach columns stay blank. Look up the date, channel and outcome in the source. A blank cell means unknown and is not flagged. |
| `unlinked_source` | The profile was combined with other sources, so the output does not show that this source, or no source, belongs to it. Look up the pair in the source row. |

Everything else goes to the real parser and resolver unchanged, and they reject it: missing, duplicate and conflicting IDs, malformed values, and working IDs without a prospect.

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

The screen starts with `findTextReasons` in `supabase/functions/_shared/salesPrivacy.ts`, the one that `save_prospect` uses for a sales profile. It reads every cell that would be written, before and after line breaks are removed, and every combined value. It also holds:

- a label before `:`, `=` or `#` that names a patient or dispute field, such as `Patient First Name:`. A business label such as `Dispute volume:` is held too.
- a patient's name, ID, birth date, record or chart without a label, such as `Patient's first name is`, `Patient's first and last names are` or `name of the patient`. A straight, curly or missing apostrophe makes no difference. After `patient's` with an apostrophe, a name, initials, birthday, address or phone number within a few words is held too.
- a link that fails the link check of a sales summary, for example because it has a patient field or an access token.

A `research_source` must also be a short name, a link or both. A name has at most 80 characters, has only letters, digits and simple punctuation, and does not mention a patient. Each part of it, between commas, semicolons, brackets, spaced dashes or sentences, must be one of these:

- a name of at most eight words that ends in a word such as directory, registry or file (`SOURCE_NOUNS`), or in an agency such as Board of Medicine. It has no word of a note, such as call, please or notes (`PROSE_WORDS`), and does not start with an instruction, such as update or contact (`ACTION_WORDS`). After the first word, a word without a capital must be a usual one, such as public or license (`DESCRIPTIVE_WORDS`).
- a source in `KNOWN_SOURCES`, such as NPPES, or a website such as `directory.example.com`.
- a date.

Other text is held as `unreviewed_source`, and so is a real source that the lists in `scripts/import/providerExportText.ts` do not know. Check it, then add it to `KNOWN_SOURCES` or use its link. `Research registry` is held too, because it starts like an instruction. A note that is worded like a name, or is inside a link, is not recognized, so read the sources in a preview too.

A sensitive cell in any row of an ID holds the prospect. A working row without a prospect is held alone.

The screen looks for known patterns, such as `Patient:` or a claim number. It cannot recognize every sensitive sentence, so read the profiles in a preview before an import. An ID that looks like a case number, such as `IDR-1234`, is held too.

## Limits

- The resolver cannot see a held prospect. `held_namesake` holds what depends on one, so settle the held rows and convert again to release it.
- A row with the right number of cells in the wrong order cannot be detected.
- `unverifiable_channel` also holds every prospect of a health system that lists one central number for several practices. Correct the export and convert again to release them.
- A phone without an area code does not match the same phone with one.
- A direct phone or email needs a source column that says so, and the exports have none.
- Reconciliation by source row and suppression across files are later steps of this work.
