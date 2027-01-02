# Provider profile

## Source paths

- `src/components/atomic-crm/contacts/ContactShow.tsx`, `ContactShowMobile.tsx`, `ResearchPanel.tsx`, `useContactOutreach.ts`
- `src/components/atomic-crm/contacts/ContactTasksList.tsx`
- `src/components/atomic-crm/tasks/Task.tsx`, `useFollowUps.ts`
- `src/components/atomic-crm/providers/supabase/provider-profile.ts`
- `e2e/provider-profile.spec.ts`

## How to get to it

Setup: a fresh isolated lane from the skill's Launch section. `factory-setup.sh` and `factory-boot.sh` print the lane's `app_port` and `api_port`. Use them for `<app_port>` and `<api_port>` below: 5175 and 54341 on slot 0, 5176 and 54361 on slot 1. Open `http://127.0.0.1:<app_port>/` and sign up a synthetic operator with a unique address at example.invalid. Then seed three synthetic providers from the checkout. On a shifted lane slot, run `export VITE_SUPABASE_URL=http://127.0.0.1:<api_port>` first.

```sh
node --env-file=.env.e2e --input-type=module <<'SEED'
import { createClient } from "@supabase/supabase-js";
const { VITE_SUPABASE_URL: url, SERVICE_ROLE_KEY: key } = process.env;
if (!["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw new Error("Local lane only");
const db = createClient(url, key, { auth: { persistSession: false } });
const run = async (query) => {
  const { data, error } = await query;
  if (error) throw error;
  return data;
};
const insert = (table, row) => run(db.from(table).insert(row));
const add = (table, row) => run(db.from(table).insert(row).select("id").single());
const marker = crypto.randomUUID().slice(0, 8);
const { id: sales_id } = await run(db.from("sales").select("id").limit(1).single());
const now = new Date().toISOString();
const company = async (label) => (await add("companies", { name: `${label} ${marker}`, sales_id })).id;
const harbor = await company("Harbor");
const northside = await company("Northside");
const firm = await company("Ledger RCM");
const provider = async (first_name, company_id) => {
  const { id } = await add("contacts", { first_name, last_name: `Profile-${marker}`, title: "Surgeon", company_id, sales_id, first_seen: now, last_seen: now, tags: [], email_jsonb: [], phone_jsonb: [] });
  await insert("contact_company_memberships", { contact_id: id, company_id, role: "doctor" });
  return id;
};
const research = async (contact_id, snapshot) => {
  const source = await add("contact_sources", { source: "provider_export", source_id: `HIDDEN-${marker}-${contact_id}`, contact_id });
  await insert("contact_research_snapshots", { contact_source_id: source.id, snapshot_key: `HIDDEN-${marker}`, captured_at: "2024-12-01T12:00:00Z", in_working_cohort: true, ...snapshot });
};
const avery = await provider("Avery", harbor);
const blake = await provider("Blake", harbor);
const casey = await provider("Casey", northside);
const npi = `9${String(Date.now()).slice(-9)}`;
await insert("contact_identifiers", { contact_id: avery, type: "npi", value: npi });
await research(avery, {
  scores: { research: 87, working_priority: 0 },
  sales_profile: "Synthetic sales profile",
  relationship_flags: { known: true, prior_client: false, referred: null },
});
await research(blake, { relationship_flags: { known: null } });
await insert("rcm_practice_links", { rcm_company_id: firm, practice_company_id: northside });
await insert("contact_restrictions", { contact_id: casey, source: "manual", reason_code: "requested" });
const DAY_MS = 24 * 60 * 60 * 1000;
const overdue = `Overdue ${marker}`;
await insert("tasks", { contact_id: avery, sales_id, type: "call", text: overdue, due_date: new Date(Date.now() - 3 * DAY_MS).toISOString() });
await insert("contact_notes", { contact_id: avery, sales_id, text: "Synthetic note", date: now });
console.log({ marker, npi, avery, blake, casey, overdue });
SEED
```

Avery is a priority contact with research, a note and a follow-up that was due three days ago. Without the note, Today shows the setup steps instead of its cards. Blake is a priority lead whose snapshot has no scores. Casey is restricted, has no research, and works in a separate practice that Ledger RCM bills for. A restriction also blocks the channels of the contact's practice, so Casey does not share one with the others.

Run every step at 1280×800 and 390×844. At 1280×800, open `http://127.0.0.1:<app_port>/#/contacts/<id>/show`. The **Provider research** card is the last card of the right column. At 390×844, open the same address with `?tab=details` at the end, or press the **Details** tab. The card comes after Personal info.

1. Open Avery. **Suppression** is `Not suppressed`, **Priority** is `Yes`, and **NPI** is the seeded number. **Practices and firms** links to Harbor, as `Doctor`. Under `Provider export` and `Captured Dec 1, 2024`, **Sales profile** is `Synthetic sales profile`, **Score: Research** is `87` and **Score: Working priority** is `0`. The card shows no text that starts with `HIDDEN`.
2. On the same card, **Known relationship** is `Yes`, **Prior client** is `No` and **Referred** is `Unknown`. `No` has a cross and a solid border. `Unknown` has a dashed circle and a dashed border.
3. Open Blake. **Priority** is `Yes` and **Known relationship** is `Unknown`. **NPI** and **Sales profile** have a label and no value. The card says `Research not available`.
4. Open Casey. **Suppression** is `Suppressed`, in red with a ban icon. **Practices and firms** lists Northside as `Doctor` and Ledger RCM as `Billing firm`. **Priority** and **Known relationship** are `Unknown`, and the card says `Research not available`. Follow the Ledger RCM link: the firm's page opens.
5. Block requests to `/rest/v1/contact_research` in the browser, open Avery and reload. After a few automatic retries, the card says `Provider research could not be loaded.` with **Retry**. The rest of the record is still there.
6. Unblock the requests, move to **Retry** with the Tab key and press Enter. The alert goes away, the values of step 1 are back, and the focus is on the card.
7. Block the requests again, open Casey and reload. The card still says `Suppressed` above the alert. Unblock the requests.
8. Block requests to `/rest/v1/contact_restrictions`, open Avery and reload. **Suppression** is `Checking`, then `Could not be checked`, and never `Not suppressed`. Unblock the requests.

### Follow-ups

Steps 9 to 14 complete the seeded follow-up. Run the seed again before you repeat them at the other viewport. Both sizes use the same **Follow-ups** card. On desktop, it is in the right column of the contact page. On mobile, open `http://127.0.0.1:<app_port>/#/contacts/<id>/show?tab=tasks`, or press the **Follow-ups** tab.

9. Open Avery. The seeded follow-up shows its due date in orange. Select its description to open its actions menu. The first line is `Assigned to` and the operator's name, and there is one such line.
10. Schedule a second follow-up due tomorrow: **Add follow-up** on the card, or **Create** then **Task** in the bottom bar on mobile. It appears once, with its due date, and its menu names the operator.
11. Reschedule the second follow-up: open its menu, choose **Edit**, set a later **Due date** and save. On desktop, wait for the toast to close, because the change is saved then. In the network log, the change is a `POST` to `/rest/v1/rpc/execute_crm_command` with `reschedule_task`, and no `PATCH` to `/rest/v1/tasks` has a `due_date`. Reload: the later date is still there. Then edit the **Description** and the **Due date** together and save. This time there is no command: one `PATCH` to `/rest/v1/tasks` has both, so they are saved or refused together.
12. Open Today. The seeded follow-up is under **Overdue**. Go back to Avery.
13. Select the checkbox of each follow-up and close each toast. The change is saved when the toast closes, as `complete_task`. Both are struck through, and their checkboxes are checked and cannot be changed. Their due dates are not orange. Their menus still name the operator and offer only **Delete**.
14. Reload. For five minutes after completion, both stay in the list as in step 13, with the same due dates and operator. After that they are gone. Open Today: neither is listed.
15. Seed again and open the new Avery in two tabs. Complete the follow-up in the first tab and close the toast. In the second tab, without a reload, choose **Postpone to tomorrow**. The app says `This follow-up is already completed, so nothing was saved.` and the list then shows it completed, with its earlier due date.

## Teardown and evidence

Keep sanitized desktop and mobile screenshots of the card after steps 1, 3, 4, 5, 6 and 7, and of the follow-ups after steps 9, 11, 13, 14 and 15, the marker and the tested commit. Discard the lane: a restricted contact cannot be deleted. The Playwright fixtures reset data, so run `e2e/provider-profile.spec.ts` in a separate test instance from the observation session. `npx playwright test --project=provider-edit --no-deps provider-profile` runs that spec alone.
