# Account roster

## Source paths

- `src/components/atomic-crm/companies/CompanyShow.tsx`, `CompanyHeader.tsx`, `CompanyTypePill.tsx`
- `src/components/atomic-crm/companies/CompanyRoster.tsx`, `useCompanyRoster.ts`
- `src/components/atomic-crm/companies/CompanyEdit.tsx`, `CompanyInputs.tsx`, `CompanyVendorInputs.tsx`, `vendorFacts.ts`
- `src/components/atomic-crm/companies/AccountLinks.tsx`, `useAccountLinks.ts`
- `src/components/atomic-crm/companies/CurrentVendorCard.tsx`, `CurrentVendorDialog.tsx`, `CompanyListFilter.tsx`, `CompanyTable.tsx`
- `src/components/atomic-crm/contacts/ContactDetailsCard.tsx`
- `src/components/atomic-crm/providers/supabase/account-roster.ts`
- `e2e/account-roster.spec.ts`

## How to get to it

Setup: a fresh isolated lane from the skill's Launch section. `factory-setup.sh` and `factory-boot.sh` print the lane's `app_port` and `api_port`. Use them for `<app_port>` and `<api_port>` below: 5175 and 54341 on slot 0, 5176 and 54361 on slot 1. Open `http://127.0.0.1:<app_port>/` and sign up a synthetic operator with a unique address at example.invalid. Then seed four synthetic accounts, three contacts and one deal from the checkout. On a shifted lane slot, run `export VITE_SUPABASE_URL=http://127.0.0.1:<api_port>` first.

```sh
mkdir -p test-results
node --env-file=.env.e2e --input-type=module > test-results/account-roster-seed.json <<'SEED'
import { createClient } from "@supabase/supabase-js";
const { VITE_SUPABASE_URL: url, SERVICE_ROLE_KEY: key } = process.env;
if (!["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw new Error("Local lane only");
const db = createClient(url, key, { auth: { persistSession: false } });
const run = async (query) => {
  const { data, error } = await query;
  if (error) throw error;
  return data;
};
const add = (table, row) => run(db.from(table).insert(row).select("id").single());
const marker = crypto.randomUUID().slice(0, 8);
const { id: sales_id } = await run(db.from("sales").select("id").limit(1).single());
const now = new Date().toISOString();
const account = async (label) => {
  const name = `${label} ${marker}`;
  return { name, ...(await add("companies", { name, sales_id })) };
};
const group = await account("Harbor Surgical Group");
const secondPractice = await account("Northside Practice");
const firm = await account("Ledger RCM");
const annex = await account("Empty Annex");
const member = async (first_name, title, employer, role, accounts) => {
  const { id } = await add("contacts", { first_name, last_name: `Roster-${marker}`, title, company_id: employer.id, sales_id, first_seen: now, last_seen: now, tags: [], email_jsonb: [], phone_jsonb: [] });
  await run(db.from("contact_company_memberships").insert(accounts.map((company) => ({ contact_id: id, company_id: company.id, role }))));
  await run(db.from("contact_notes").insert({ contact_id: id, sales_id, text: `${first_name} synthetic note ${marker}`, status: "cold" }));
  await run(db.rpc("log_crm_activity", { p_event: { source: "verify", source_event_id: `${marker}-${id}`, channel: "call", direction: "outbound", occurred_at: now, summary: `Synthetic intro call with ${first_name}`, contact_id: id, company_id: accounts[0].id } }));
  return id;
};
const contactIds = [
  await member("Avery", "Surgeon", group, "doctor", [group]),
  await member("Blake", "Surgeon", group, "doctor", [group]),
  await member("Morgan", "Account lead", firm, "rcm_manager", [group, secondPractice]),
];
await run(db.from("rcm_practice_links").insert([group, secondPractice].map(({ id }) => ({ rcm_company_id: firm.id, practice_company_id: id }))));
await add("deals", { name: `Synthetic pilot ${marker}`, company_id: group.id, contact_ids: [], stage: "initial", sales_id });
console.log(JSON.stringify({ marker, group, secondPractice, firm, annex, contactIds }, null, 2));
SEED
```

The file holds the marker and the ids. Avery and Blake are doctors whose own company is the group, and each also has a membership row for it, so a faulty roster would list them twice. Morgan works for Ledger RCM and manages billing for both practices.

This independent read prints the type and current vendor of each account, the saved links, and the roster, history and number of deals that a link, type or vendor change must not touch. Save its first output as the baseline.

```sh
node --env-file=.env.e2e --input-type=module <<'READ'
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
const { VITE_SUPABASE_URL: url, SERVICE_ROLE_KEY: key } = process.env;
if (!["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw new Error("Local lane only");
const db = createClient(url, key, { auth: { persistSession: false } });
const { group, secondPractice, firm, annex, contactIds } = JSON.parse(readFileSync("test-results/account-roster-seed.json", "utf8"));
const read = async (table, columns, column, ids, orderBy) => {
  const query = db.from(table).select(columns).in(column, ids);
  const { data, error } = await orderBy.reduce((ordered, name) => ordered.order(name), query);
  if (error) throw error;
  console.log(table);
  console.table(data);
};
await read("companies", "id, company_type, vendor_arrangement, vendor_name, vendor_type, vendor_handles", "id", [group, secondPractice, firm, annex].map(({ id }) => id), ["id"]);
await read("rcm_practice_links", "rcm_company_id, practice_company_id", "rcm_company_id", [firm.id], ["practice_company_id"]);
await read("contact_company_memberships", "contact_id, company_id, role", "contact_id", contactIds, ["company_id", "contact_id"]);
await read("contact_notes", "id, contact_id, text, date", "contact_id", contactIds, ["id"]);
await read("crm_activity_events", "id, contact_id, company_id, summary, occurred_at", "contact_id", contactIds, ["id"]);
const { count, error } = await db.from("deals").select("id", { count: "exact", head: true }).eq("company_id", group.id);
if (error) throw error;
console.log("deals of the group:", count);
READ
```

Run steps 1 to 9 at 1280×800 and 390×844. Then run steps 10 and 11 once, in that order, at 1280×800 only. On mobile, **Edit** on the **Details** card opens the same edit page, `http://127.0.0.1:<app_port>/#/companies/<id>`. Steps 1 to 10 end in the state they started from, so one seed serves both sizes. Step 11 comes last because it leaves the group's vendor recorded as `not_known`, and an account with a recorded vendor cannot become an RCM company. An account page is `http://127.0.0.1:<app_port>/#/companies/<id>/show`. The whole roster is in the **Contacts** tab. The **Overview** tab shows its first five contacts at both sizes. The billing links are behind **More company actions** (the `...` button in the header), then **Billing relationships**, which opens a dialog. Following a link in the dialog opens that account and closes the dialog, and a reload closes it too, so open it again on each page.

1. Open the group. Its tabs read `Overview`, `Contacts 3`, `Deals 1` and `Activity`. Open **Contacts**. The roster lists Avery and Blake once each as `Doctor`, and Morgan once as `RCM manager`.
2. Open **Billing relationships** from the header menu. Under **Billing / RCM firms**, open Ledger RCM. The dialog closes. Open **Billing relationships** again: its **Client practices** are the group and Northside Practice.
3. Open Northside Practice from there. Its roster lists Morgan as `RCM manager` and neither doctor. Open Ledger RCM from its **Billing / RCM firms**, then the group from **Client practices**.
4. On the group, open **Billing relationships**, press **Unlink** next to Ledger RCM and reload. **Billing relationships** still says `No billing or RCM firm is linked yet.` Run the independent read: only the Northside link is left, and everything else matches the baseline.
5. Open Northside Practice. **Billing relationships** still lists Ledger RCM, and the **Contacts** tab still lists Morgan. Open Avery's contact page: the note is still there.
6. On the group, open **Billing relationships**, keep **Add as** on `Billing / RCM firm`, choose Ledger RCM under **Company**, press **Link** and reload. **Billing relationships** lists Ledger RCM once. The independent read matches the whole baseline.
7. Repeat steps 4 and 6 with only the keyboard, from the header menu on. Focus stays visible, and **Escape** closes the dialog and returns to **More company actions**.
8. Open Empty Annex. The **Contacts** tab says `No contacts found`. **Billing relationships** says `No billing or RCM firm is linked yet.` and `No client practice is linked yet.`
9. Open the group in two browser tabs. Unlink Ledger RCM in the first, then reload the second. In **Billing relationships**, choose Ledger RCM in both and press **Link** in the first, then in the second. The second says `These accounts are already linked.`, and the independent read matches the baseline.
10. On the group, press **Edit** on the **Details** card of the **Overview** tab. **Type (required)** reads `Provider`. Set it to `RCM company` and press **Save company**. Close the `Element updated` notification, because the change is sent when it closes. Open the edit page again and reload it. **Type (required)** reads `RCM company`, and there is no **Current vendor** section. In the independent read, `company_type` of the group is `rcm` and everything else matches the baseline: the links, memberships, notes, activities and `deals of the group: 1`. Then set **Type (required)** back to `Provider`, save and close the notification the same way. The independent read matches the whole baseline.
11. On the group's **Overview** tab, the **Current vendor** card says `We do not know who handles their billing or NSA disputes.` Press **Add what you know**. Type `Meridian Claims Law` in **Vendor**, choose `Law firm` in **Type** and `NSA disputes` in **Handles**, and press **Save**. The dialog closes. Check each place after a reload:
    - The **Current vendor** card shows `Meridian Claims Law`, `Law firm` and `NSA disputes`.
    - **Companies** shows `Meridian Claims Law` under **Current vendor** in the group's row.
    - In the side menu under **Filter companies**, open **Current vendor** and choose `Meridian Claims Law`. The list shows the group, and not Northside Practice, Ledger RCM or Empty Annex.
    - Open Avery, then Blake, from the group's **Contacts** tab. The **Details** card of each shows `Meridian Claims Law` next to **Current vendor**.

    In the independent read, the group has `vendor_arrangement` `outside_vendor`, `vendor_name` `Meridian Claims Law`, `vendor_type` `law_firm` and `vendor_handles` `NSA disputes`. Everything else matches the baseline. Then press **Edit** on the **Current vendor** card, choose `Not known` in **Vendor**, press **Save** and reload. The card says `We do not know who handles their billing or NSA disputes.` again. In the independent read, `vendor_arrangement` of the group is `not_known`, its other vendor columns are `null`, and everything else matches the baseline.

## Teardown and evidence

Keep sanitized desktop and mobile screenshots of the group roster, the firm's client practices, the second practice, the group after unlinking and after linking, and its edit page after the reload in step 10. From step 11, keep the **Current vendor** card, the filtered companies list and Avery's **Details** card, before the vendor is set back to `Not known`. Capture the viewport only: a full-page capture resizes the page and can come out blank. Also keep the baseline and later reads, the fixture marker and the tested commit. Delete `test-results/account-roster-seed.json` and discard the lane. The Playwright fixtures reset data, so run `e2e/account-roster.spec.ts` in a separate test instance from the observation session.
