# Activity log

This journey logs a call on a contact through the same server command as the app, and checks that the timeline shows who called, what happened and the outcome, once. The form that logs a call from the contact page is not part of it yet.

## Source paths

- `src/components/atomic-crm/activity/RecordTimeline.tsx`, `TimelineEntry.tsx`, `TimelineOutcome.tsx`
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
5. Open a new browser context without stored data, sign in as the operator and open the same address. Steps 2 and 3 hold in the light and dark themes.

After step 5, read the saved state independently:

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

There is one event: `manual`, `call`, `outbound` and `spoke`, with `actor_type` `human` and the operator's id as `actor_sales_id`. The timeline lists the `call` first with `outcome` `spoke`, then the `note` and `contact_added`, both with a null `outcome`. `last_seen` is the time of the call.

## Teardown and evidence

Keep sanitized screenshots of the timeline in both themes, before and after the fresh session. Keep the output of the seed and of the independent read, the fixture marker and the tested commit. Then delete the fixtures by marker, or discard the lane.

```sh
docker exec -i supabase_db_<project_id> psql -U postgres -v ON_ERROR_STOP=1 -v marker=<marker> <<'CLEAN'
delete from public.contacts where company_id in (select id from public.companies where name = 'Harbor ' || :'marker');
delete from public.companies where name = 'Harbor ' || :'marker';
CLEAN
```
