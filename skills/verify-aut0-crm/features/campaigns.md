# Campaigns

A teammate opens the campaign list, sees the state of each campaign and who prepared it, and narrows it with the tabs. On a wide screen they also start a draft, from the list or from selected contacts. Nothing in this journey sends mail.

## Source paths

- `src/components/atomic-crm/campaigns/CampaignList.tsx`, `CampaignRows.tsx`, `CampaignBuilder.tsx`, `CampaignForm.tsx`, `campaignDraft.ts`, `useDraftKey.ts`
- **Start a campaign** in `src/components/atomic-crm/contacts/ContactSelectionBar.tsx`
- `src/components/atomic-crm/providers/supabase/campaigns.ts`
- `src/components/atomic-crm/providers/commons/messages/campaigns.ts`
- `#/campaigns`, `#/campaigns/create` and `#/campaigns/:id` in `src/components/atomic-crm/root/CRM.tsx`
- `public.save_campaign_draft`, `public.save_campaign`, `public.build_campaign_people`, `public.set_campaign_steps`, `public.set_campaign_messages` and `public.submit_campaign` in `supabase/schemas/14_campaigns.sql`

## How to get to it

Setup: a fresh isolated lane from the skill's Launch section. `factory-setup.sh` and `factory-boot.sh` print the lane's `app_port`, `api_port` and `project_id`. Use them for `<app_port>`, `<api_port>` and `<project_id>` below: 5175, 54341 and `atomic-crm-e2e` on slot 0. On a shifted lane slot, run `export VITE_SUPABASE_URL=http://127.0.0.1:<api_port>` first.

Seed the people from the checkout before each screen size. Riley Chen and Sam Patel share a new fixture run, so they see no campaign from an earlier seed:

```sh
mkdir -p test-results
node --env-file=.env.e2e --input-type=module > test-results/campaigns-seed.json <<'PEOPLE'
import { createClient } from "@supabase/supabase-js";
const { VITE_SUPABASE_URL: url, SERVICE_ROLE_KEY: key } = process.env;
if (!["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw new Error("Local lane only");
const db = createClient(url, key, { auth: { persistSession: false } });
const run = async (query) => {
  const { data, error } = await query;
  if (error) throw error;
  return data;
};
const marker = crypto.randomUUID().slice(0, 8);
const password = "synthetic-password";
const run_id = `campaigns-${marker}`;
const member = async (first_name, last_name, fixture_run_id) => {
  const id = crypto.randomUUID();
  const email = `${first_name.toLowerCase()}-${marker}@example.invalid`;
  await run(db.from("user_invitations").insert({ user_id: id }));
  await run(db.auth.admin.createUser({ id, email, password, email_confirm: true, user_metadata: { first_name, last_name } }));
  return run(db.from("sales").update({ fixture_run_id }).eq("user_id", id).select("id, email").single());
};
await run(db.from("fixture_runs").insert({ run_id }));
await member("Bootstrap", "Member", null);
const riley = await member("Riley", "Chen", run_id);
const sam = await member("Sam", "Patel", run_id);
console.log(JSON.stringify({ marker, password, riley, sam }, null, 2));
PEOPLE
```

After step 1, add a synthetic connected inbox for Riley. It holds no Google credential:

```sh
docker exec supabase_db_<project_id> psql -U postgres -v ON_ERROR_STOP=1 -c "insert into public.crm_google_accounts (account_id, account_email, owner_sales_id, capabilities, status, connected_at, fixture_run_id) select encode(sha256(convert_to(email, 'UTF8')), 'hex'), email, id, '{https://www.googleapis.com/auth/gmail.send}', 'connected', now(), fixture_run_id from public.sales where email = 'riley-<marker>@example.invalid'"
```

Then save Sam's draft and send Riley's campaign for approval, through the server functions the app uses:

```sh
node --env-file=.env.e2e --input-type=module <<'CAMPAIGNS'
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
const { VITE_SUPABASE_URL: url, VITE_SB_PUBLISHABLE_KEY: key } = process.env;
if (!["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw new Error("Local lane only");
const { marker, password, riley, sam } = JSON.parse(readFileSync("test-results/campaigns-seed.json", "utf8"));
const run = async (query) => {
  const { data, error } = await query;
  if (error) throw error;
  return data;
};
const signIn = async ({ email }) => {
  const api = createClient(url, key, { auth: { persistSession: false } });
  await run(api.auth.signInWithPassword({ email, password }));
  return api;
};
const [asRiley, asSam] = [await signIn(riley), await signIn(sam)];
await run(asSam.rpc("save_campaign", { p_campaign: { name: `RCM companies ${marker}`, goal: "Companies that sell billing services", audience_filter: {} } }));
const now = new Date().toISOString();
const contacts = await run(asRiley.from("contacts").insert(["Jordan", "Morgan"].map((first_name) => ({ first_name, last_name: `Prospect-${marker}`, sales_id: riley.id, first_seen: now, last_seen: now, tags: [], email_jsonb: [{ email: `${first_name.toLowerCase()}-${marker}@example.invalid`, type: "Work" }], phone_jsonb: [] }))).select("id"));
const p_campaign_id = await run(asRiley.rpc("save_campaign", { p_campaign: {
  name: `Anesthesia groups ${marker}`, goal: "Anesthesiology, 10 or more people", audience_filter: {},
  start_date: "2027-02-01", daily_new_people: 10, sending_start_hour: 9, sending_end_hour: 16, time_zone: "America/New_York",
  sending_account_ids: [createHash("sha256").update(riley.email).digest("hex")],
  postal_address: "12 Harbor Way, Springfield", unsubscribe_line: "Tell us if you would rather not hear from us.",
} }));
await run(asRiley.rpc("build_campaign_people", { p_campaign_id, p_contact_ids: contacts.map(({ id }) => id) }));
const steps = await run(asRiley.rpc("set_campaign_steps", { p_campaign_id, p_steps: [{ day_offset: 0, purpose: "Introduce aut0" }, { day_offset: 4, purpose: "Follow up" }] }));
const people = await run(asRiley.from("crm_campaign_people").select("id").eq("campaign_id", p_campaign_id));
await run(asRiley.rpc("set_campaign_messages", { p_campaign_id, p_messages: people.flatMap(({ id }) => steps.map(({ step_id }) => ({ person_id: id, step_id, subject: "Synthetic hello", body: "Synthetic message for a local lane." }))) }));
await run(asRiley.rpc("submit_campaign", { p_campaign_id }));
CAMPAIGNS
```

This is the independent read. It shows two rows, `draft` for Sam and `needs_approval` for Riley with 2 people and 4 messages:

```sh
docker exec supabase_db_<project_id> psql -U postgres -v ON_ERROR_STOP=1 -c "select name, status, first_name, (select count(*) from public.crm_campaign_people where campaign_id = campaign.id) as people, (select count(*) from public.crm_campaign_messages where campaign_id = campaign.id) as messages from public.crm_campaigns as campaign join public.sales as owner on owner.id = owner_sales_id where name like '%<marker>' order by campaign.id"
```

Run the steps at 1280×800, then seed again and repeat them at 390×844, each time in a new browser context. `<page>` is `http://127.0.0.1:<app_port>/#/campaigns`. The sidebar has no Campaigns link yet, so open the address.

1. Before the inbox and the campaigns are seeded, sign in as Riley and open `<page>`. The list says `No campaigns yet`. At 1280 px, the empty state offers **New campaign**, which links to `#/campaigns/create`. On mobile, **New campaign** is above the tabs.
2. Add the inbox, seed the campaigns and reload. Compare the rows with the independent read. At 1280 px, the table has the columns Campaign, Status, Sent, Replies, Meetings and Prepared by. `Anesthesia groups <marker>` shows `Needs approval`, `Not started` and `Riley Chen`. `RCM companies <marker>` shows `Draft`, `Not started` and `Sam Patel`. Replies and Meetings are blank. On mobile, each campaign is a card with the same facts.
3. Using only the keyboard, press **Drafts**: only Sam's campaign is listed. Press **Needs approval**: only Riley's is listed. Press **Finished**: the list says `No campaigns here`. Press **Show all campaigns**: both are back and focus is on the page title.
4. Block requests to `/rest/v1/crm_campaigns` in the browser and reload. The page says `Campaigns could not be loaded.` with **Retry**, and shows no campaign. Unblock them and press **Retry**: both rows come back.
5. On mobile, press **New campaign**. The page says `Use a wider screen to build a campaign.` and stays on the list.
6. Switch between the light and the dark theme. All text stays readable, and nothing scrolls sideways. The page has no What is working or Sending health card and does not mention AI.

### Start a draft

Continue at 1280×800 as Riley, after step 6.

7. Press **New campaign**. The page at `#/campaigns/create` has the title `New campaign` and the breadcrumb `Campaigns > New campaign`. Press **Save draft** without a name: the page says `Enter a campaign name.` and the name field has the focus.
8. Type `From list <marker>` and reload before saving. The name is still there, and the independent read below does not list it. Using only the keyboard, move to **Save draft**, which shows its focus, and press Enter. The address becomes `#/campaigns/<id>`. Reload: the name is still there.
9. Open `#/contacts`, select `Jordan Prospect-<marker>` and `Morgan Prospect-<marker>`, and press **Start a campaign** in the selection bar. The builder says `2 selected contacts`. Name the campaign `From contacts <marker>` and press **Save draft**.
10. Change that name, block requests to `/rest/v1/rpc/save_campaign_draft` and press **Save draft**. The page says `The campaign could not be saved.` and keeps the new name, also after a reload. Unblock the requests and save: the name is saved.
11. Open `#/campaigns/999999999`. The page says `Campaign not found` and links to all campaigns.
12. Repeat steps 7 and 9 in the other theme, without saving. All text stays readable, the focus is visible and nothing scrolls sideways. There is no **Send for approval**, no preview and no mention of AI.

At 390×844, open `#/campaigns/create`. The page says `Use a wider screen to build a campaign.`, has no form, and links to all campaigns. The page of one campaign is not on phones yet, so a campaign's name opens `Not Found` there.

This is the independent read after step 9. Both campaigns are `draft`. `From list <marker>` has 0 people. `From contacts <marker>` has 2 people, and its `audience_filter` holds their two contact ids:

```sh
docker exec supabase_db_<project_id> psql -U postgres -v ON_ERROR_STOP=1 -c "select id, name, status, audience_filter, (select count(*) from public.crm_campaign_people where campaign_id = campaign.id) as people from public.crm_campaigns as campaign where name like 'From % <marker>' order by id"
```

## Teardown and evidence

Keep sanitized desktop and mobile screenshots of the empty state, the two campaigns in both themes, one tab, the failed load, the builder with two selected contacts in both themes and the phone notice. Capture the viewport only. Also keep the independent reads, the fixture marker and the tested commit. Delete `test-results/campaigns-seed.json` and discard the lane.
