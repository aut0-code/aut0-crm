# Prospect list

## Source paths

- `src/components/atomic-crm/contacts/ContactList.tsx`, `ContactListContent.tsx`, `ContactListStates.tsx`, `ContactSelectionBar.tsx`, `ContactTable.tsx`, `ProspectOutreachLink.tsx`, `ContactListFilter.tsx`
- `src/components/atomic-crm/contacts/ProspectCohortSwitch.tsx`, `ProspectFilters.tsx`, `ContactShowMobile.tsx`
- `src/components/atomic-crm/layout/Sidebar.tsx`, `src/components/atomic-crm/layout/side-section/`
- `src/components/atomic-crm/contacts/ContactShow.tsx`, `ContactListNavigator.tsx`, `useContactListNavigation.ts`, `ContactPersonalInfo.tsx`, `useContactProspect.ts`
- `src/components/atomic-crm/providers/supabase/prospect-list.ts`
- `e2e/prospect-list.spec.ts`

## How to get to it

Setup: a fresh isolated lane from the skill's Launch section. `factory-setup.sh` and `factory-boot.sh` print the lane's `app_port` and `api_port`. Use them for `<app_port>` and `<api_port>` below: 5175 and 54341 on slot 0, 5176 and 54361 on slot 1. Open `http://127.0.0.1:<app_port>/` and sign up a synthetic operator with a unique address at example.invalid. Then seed three synthetic prospects from the checkout. On a shifted lane slot, run `export VITE_SUPABASE_URL=http://127.0.0.1:<api_port>` first.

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
const add = (table, row) => run(db.from(table).insert(row).select("id").single());
const marker = crypto.randomUUID().slice(0, 8);
const { id: sales_id } = await run(db.from("sales").select("id").limit(1).single());
const now = new Date().toISOString();
const practice = (name) => add("companies", { name: `${name} ${marker}`, sales_id });
const prospect = (first_name, title, company_id, { status, phone_jsonb = [] }) =>
  add("contacts", { first_name, last_name: `Prospect-${marker}`, title, company_id, sales_id, first_seen: now, last_seen: now, tags: [], email_jsonb: [], phone_jsonb, status });
const harbor = await practice("Harbor");
const northside = await practice("Northside");
const avery = await prospect("Avery", "Dermatology", harbor.id, { status: "hot" });
const blake = await prospect("Blake", "Cardiology", harbor.id, { status: "hot" });
const casey = await prospect("Casey", "Dermatology", northside.id, { status: "cold", phone_jsonb: [{ number: "+1 555 010 0199", type: "Work" }] });
await add("contact_channels", { company_id: harbor.id, kind: "phone", value: "+1 555 010 0100" });
await add("contact_channels", { contact_id: avery.id, kind: "email", value: `avery-${marker}@example.invalid` });
await add("contact_channels", { contact_id: casey.id, kind: "email", value: `casey-${marker}@example.invalid` });
await run(db.from("contact_restrictions").insert({ contact_id: casey.id, source: "manual", reason_code: "requested" }));
for (const { id } of [avery, blake]) {
  const source = await add("contact_sources", { source: "prospect-list", source_id: `${marker}-${id}`, contact_id: id });
  await run(db.from("contact_research_snapshots").insert({ contact_source_id: source.id, snapshot_key: marker, captured_at: now, in_working_cohort: true }));
}
console.log({ marker, contacts: await run(db.from("contacts").select("id, first_name, title").like("last_name", `%${marker}`)) });
SEED
```

Avery and Blake are in the working cohort. Casey is restricted and sits in a separate practice, because a restriction also blocks the channels of the contact's practice.

Run every step at 1280×800 and 390×844. On desktop, the filters are in the side menu under **Filter contacts**. Practice and Specialty open a list to search and pick from. On mobile, the filters are in the sheet behind the filter button in the header, and **Confirm** closes it. The sheet shows the count (`<n> prospects`) under its title. The list itself shows no count: a screen reader hears it when it changes. A dot marks the filter button while a filter of the sheet is applied. **Priority** alone adds no dot.

1. Open `http://127.0.0.1:<app_port>/#/contacts`. **All** is pressed. On desktop, the title reads `3 people at <companies> companies`, with every company of the lane counted. On mobile, the open filter sheet reads `3 prospects`. On desktop, the contacts are in a table, and its Reach column shows `Direct` for Avery, `Shared office` for Blake and `Do not contact` for Casey. On mobile, each contact is one full-width row with its avatar, name, practice, last activity, reach and status, and the reach reads the same as on desktop. The seed gives Avery and Blake the status `hot` and Casey `cold`, so on mobile their status chips read `Hot`, `Hot` and `Cold`. Each reach has its own icon and text. At 1280×800, every table row is 64 px high, the table does not scroll sideways, and a click in a row outside its links and checkbox opens that contact.
2. Apply one filter at a time and press **Priority**, then **All**. The filter stays on and the count and rows match this table. On desktop, the title reads `<n> of 3 people` while a filter or **Priority** is on, for example `2 of 3 people`. On mobile, the open filter sheet reads `<n> prospects`. Remove the filter before the next one. On desktop, **Clear 1** appears beside the **Filter contacts** heading while a filter is on, and removes it. Above the list there is only **All**, **Priority**, the search box and the sort menu.

   | Filter | All | Priority |
   | --- | --- | --- |
   | None | 3 | 2 |
   | Practice Harbor | 2 | 2 |
   | Specialty Dermatology | 2 | 1 |
   | Contactable | 2 | 2 |
   | Not contactable | 1 | 0 |

3. With Not contactable and Priority on, the list says `No contacts match these filters` on desktop and `No contacts found` on mobile, and the switch and filters stay on screen.
4. Repeat Priority, Practice, Specialty and Contactable with only the keyboard, in the side menu on desktop and in the sheet on mobile. Focus stays visible.
5. At 1280×800, block requests to `/rest/v1/contact_outreach_eligibility` in the browser and reload. After a few automatic retries, the list shows `Contacts could not be loaded.` and **Retry**. Unblock them and press **Retry**: the three prospects come back.
6. Filter by Specialty Dermatology and press **Priority**: only Avery is listed. Open Avery, then return with **Contacts** in the navigation (on mobile, the back arrow in the header). **Priority** is still pressed, the filter is still on (in the side menu on desktop, above the list on mobile) and the count reads `1 of 3 people` on desktop and `1 prospect` in the open filter sheet on mobile. Open Avery again and return with the browser's Back button: same result.
7. Get a list without results: at 1280×800, type `UnmatchedQuery` in the search box; at 390×844, enter `No such specialty` as Specialty and confirm. On desktop, the list says `No contacts match these filters` and the button is **Clear filters**. On mobile, it says `No contacts found` and the button is **Clear search and filters**. Press the button, once with the pointer and once with the keyboard. **All** is pressed, the search box and filters are empty and the three prospects are back.
8. With no filter on desktop, Avery's row has an **Email** link to `mailto:avery-<marker>@example.invalid` and Blake's a **Call** link to `tel:+15550100100`. Casey's row has neither, and its Next step reads `Unavailable`. Do not activate the links. On mobile, no row has an outreach link: opening the row leads to the record page, which has them.
9. Open Casey (on mobile, then the **Details** tab). The page shows `Not contactable` on desktop or `Do not contact` on mobile, and the phone number `+1 555 010 0199` as plain text, without a `tel:` or `mailto:` link. At 1280×800, press **More contact actions**, then **Edit contact**: the page has no panel beside the form and no such link either.
10. At 1280×800, choose **Hot** under **Status** in the side menu. The title reads `2 of 3 people`. Open the first contact from the table. The side menu shows `Hot contacts` with Avery and Blake, the open one highlighted, and **Previous contact** does nothing. Press **Next contact**: the second contact opens and is highlighted, and **Next contact** does nothing. Press **Back to the list**: **Hot** is still pressed and the title reads `2 of 3 people`. Paste the address of Avery's page in a new tab: the side menu has no contact list.

## Teardown and evidence

Keep sanitized desktop and mobile screenshots of the three badges, of each count, of the list after each return, of the empty search before and after clearing it, of Casey's row and record page, and of the side menu on the second contact of step 10. Keep the fixture marker and the tested commit. Discard the lane: a restricted contact cannot be deleted. The Playwright fixtures reset data, so run `e2e/prospect-list.spec.ts` in a separate test instance from the observation session. `--project=prospect-list --no-deps` runs that spec alone.
