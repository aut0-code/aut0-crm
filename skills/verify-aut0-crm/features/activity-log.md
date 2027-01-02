# Activity log

This journey logs a call on a contact, first through the server command and then from the **Log a call** tab of the contact page. It checks that the timeline shows who called, what happened and the outcome, once. It also checks that a text with patient details is refused and stays in the form. The phone contact page has no such form yet.

## Source paths

- `src/components/atomic-crm/activity/RecordTimeline.tsx`, `TimelineEntry.tsx`, `TimelineOutcome.tsx`
- `src/components/atomic-crm/contacts/ContactActivityComposer.tsx`, `ContactNoteComposer.tsx`
- `src/components/atomic-crm/activity/LogActivityForm.tsx`, `logActivityModel.ts`
- `src/components/atomic-crm/providers/supabase/log-contact-activity.ts`
- `src/components/atomic-crm/providers/commons/contactActivity.ts`, `messages/activity.ts`
- `public.log_contact_activity` in `supabase/schemas/02_functions.sql`
- `public.contact_timeline` in `supabase/schemas/03_views.sql`

## How to get to it

Setup: a fresh isolated lane from the skill's Launch section. `factory-setup.sh` and `factory-boot.sh` print the lane's `app_port`, `api_port` and `project_id`. Use them for `<app_port>`, `<api_port>` and `<project_id>` below: 5175, 54341 and `atomic-crm-e2e` on slot 0. Open `http://127.0.0.1:<app_port>/` and sign up a synthetic operator named `Olive Operator` with a unique address at example.invalid. Then seed from the checkout with the operator's address and password. On a shifted lane slot, run `export VITE_SUPABASE_URL=http://127.0.0.1:<api_port>` first.

```sh
OPERATOR_EMAIL=<email> OPERATOR_PASSWORD=<password> node --env-file=.env.e2e --input-type=module <<'SEED'
import { createClient } from "@supabase/supabase-js";
const { VITE_SUPABASE_URL: url, VITE_SB_PUBLISHABLE_KEY: key, SERVICE_ROLE_KEY: serviceKey, OPERATOR_EMAIL: email, OPERATOR_PASSWORD: password } = process.env;
if (!["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw new Error("Local lane only");
const connect = (apiKey) => createClient(url, apiKey, { auth: { persistSession: false } });
const run = async (query) => {
  const { data, error } = await query;
  if (error) throw error;
  return data;
};
const db = connect(serviceKey);
const operator = connect(key);
const { user } = await run(operator.auth.signInWithPassword({ email, password }));
const add = (table, row) => run(db.from(table).insert(row).select("id").single());
const hoursAgo = (hours) => new Date(Date.now() - hours * 3_600_000).toISOString();
const marker = crypto.randomUUID().slice(0, 8);
const { id: sales_id } = await run(db.from("sales").select("id").eq("user_id", user.id).single());
const practice = await add("companies", { name: `Harbor ${marker}`, sales_id });
const avery = await add("contacts", { first_name: "Avery", last_name: "Activity", title: "Dermatology", company_id: practice.id, sales_id, first_seen: hoursAgo(48), last_seen: hoursAgo(48), tags: [], avatar: {}, email_jsonb: [], phone_jsonb: [] });
await add("contact_notes", { contact_id: avery.id, text: `Synthetic note (${marker})`, date: hoursAgo(24), sales_id });
const calledAt = hoursAgo(1);
const logCall = () =>
  run(
    operator.rpc("log_contact_activity", {
      p_request_key: `verify-${marker}`,
      p_activity: { contact_id: avery.id, channel: "call", direction: "outbound", occurred_at: calledAt, summary: `Confirmed the walkthrough (${marker})`, outcome: "spoke" },
    }),
  );
console.log({ marker, avery: avery.id, first: await logCall(), retry: await logCall() });
SEED
```

Only a signed-in member can log a call, so the seed signs in as the operator for it. The seed sends the call twice with one request key, as a retry after a lost answer does. `first` has `replayed: false`, and `retry` has the same `event_id` with `replayed: true`.

Run every step at 1280×800.

1. As the operator, in the light theme, open `http://127.0.0.1:<app_port>/#/contacts/<avery>/show`, with the id that the seed printed.
2. The top entry of **Timeline** reads `Olive Operator called`, then `Confirmed the walkthrough (<marker>)`, then a `Spoke with them` chip. `Olive Operator added a note` is below it.
3. The call is there once: `Confirmed the walkthrough (<marker>)` and `Spoke with them` each appear once on the page. The note has no outcome chip.
4. Switch to the dark theme. Step 2 still holds, and the chip's text is readable on its background.
5. The card above the timeline has the tabs **Note** and **Log a call**, with **Note** open. Type `Half a note` in **Add a note**, then choose **Log a call**. The form shows **Direction**, **Outcome**, **When** with the current date and time, **What happened** and **Save call**.
6. Type `Patient name Pat Sample, date of birth 01/02/1990` in **What happened** and choose **Save call**. The form says `Not saved: leave out patient, claim and account details.` The text is still there, and the timeline has no new entry. The same happens with `Patient Pat Sample, born 01/02/1990`, `Patient Pat Sample (01/02/2001)`, `Patient Pat Sample (01/02/2025)`, `Patient Pat Sample (01/02/2026)`, `Patient Pat Sample D.O.B. 01/02/2001`, `Patient Pat Weeks (01/02/2026)` and `Patient Pat Billings (01/02/2026)`.
7. Set **Direction** to `I called` and **Outcome** to `Spoke with them`. Replace the text with `Agreed on the next step (<marker>)` and choose **Save call**. `Call saved` appears and **What happened** is empty. The top entry of **Timeline** reads `Olive Operator called`, then that text, then a `Spoke with them` chip. The text is there once.
8. Choose **Note**. `Half a note` is still there. Clear it.
9. Reload the page. The call of step 7 is still the top entry, once.
10. Open a new browser context without stored data, sign in as the operator and open the same address. The call of step 7 is the top entry and the call of step 2 is below it, each once, in the light and dark themes.

After step 10, read the saved state independently:

```sh
CONTACT_ID=<avery> node --env-file=.env.e2e --input-type=module <<'READ'
import { createClient } from "@supabase/supabase-js";
const { VITE_SUPABASE_URL: url, SERVICE_ROLE_KEY: key, CONTACT_ID } = process.env;
if (!["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw new Error("Local lane only");
const db = createClient(url, key, { auth: { persistSession: false } });
const run = async (query) => {
  const { data, error } = await query;
  if (error) throw error;
  return data;
};
console.log(await run(db.from("crm_activity_events").select("id, source, channel, direction, outcome, summary, occurred_at, actor_type, actor_sales_id").eq("contact_id", CONTACT_ID)));
console.log(await run(db.from("contact_timeline").select("id, entry_kind, actor_kind, actor_sales_id, outcome").eq("contact_id", CONTACT_ID).order("occurred_at", { ascending: false })));
console.log(await run(db.from("contacts").select("last_seen").eq("id", CONTACT_ID).single()));
READ
```

There are two events: the seeded call and the call of step 7. Each is `manual`, `call`, `outbound` and `spoke`, with `actor_type` `human` and the operator's id as `actor_sales_id`. No event has a text of step 6. The timeline lists the two `call` entries first with `outcome` `spoke`, the one of step 7 on top, then the `note` and `contact_added`, both with a null `outcome`. `last_seen` is the time of the call of step 7.

## Teardown and evidence

Keep sanitized screenshots of the timeline in both themes, before and after the fresh session, and of the refused text. Keep the output of the seed and of the independent read, the fixture marker and the tested commit. Then delete the fixtures by marker, or discard the lane.

```sh
docker exec -i supabase_db_<project_id> psql -U postgres -v ON_ERROR_STOP=1 -v marker=<marker> <<'CLEAN'
delete from public.contacts where company_id in (select id from public.companies where name = 'Harbor ' || :'marker');
delete from public.companies where name = 'Harbor ' || :'marker';
CLEAN
```
