# Reply review

This journey matches a held shared-inbox reply to the practice that a teammate chooses, and checks that it is logged once, as activity only. It then records explicit interest on a known contact's reply and checks that one initial agreement opens, even when the first response is lost. Last, it matches a held meeting to one person and checks that it is on their timeline once.

## Source paths

- `src/components/atomic-crm/dashboard/ReplyReview.tsx`, `ReplyMatchForm.tsx`, `Dashboard.tsx`, `MobileDashboard.tsx`
- `src/components/atomic-crm/root/CRM.tsx`
- `src/components/atomic-crm/providers/supabase/reply-review.ts`
- `public.resolve_crm_match` and `public.log_crm_interest` in `supabase/schemas/02_functions.sql`
- `e2e/reply-review.spec.ts`
- `src/components/atomic-crm/dashboard/ReplyReview.meeting.test.tsx`

## How to get to it

Setup: a fresh isolated lane from the skill's Launch section. `factory-setup.sh` and `factory-boot.sh` print the lane's `app_port`, `api_port` and `project_id`. Use them for `<app_port>`, `<api_port>` and `<project_id>` below: 5175, 54341 and `atomic-crm-e2e` on slot 0. Open `http://127.0.0.1:<app_port>/` and sign up a synthetic operator with a unique address at example.invalid. Then seed from the checkout. On a shifted lane slot, run `export VITE_SUPABASE_URL=http://127.0.0.1:<api_port>` first.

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
const doctor = (first_name, company_id) =>
  add("contacts", { first_name, last_name: `Reply-${marker}`, title: "Dermatology", company_id, sales_id, first_seen: now, last_seen: now, tags: [], avatar: {}, email_jsonb: [], phone_jsonb: [] });
const harbor = await practice("Harbor");
const northside = await practice("Northside");
const eastgate = await practice("Eastgate");
await doctor("Avery", harbor.id);
await doctor("Blake", northside.id);
const devon = await doctor("Devon", eastgate.id);
for (const { id } of [harbor, northside]) {
  await add("contact_channels", { company_id: id, kind: "email", value: `group-${marker}@example.invalid` });
}
await add("contact_channels", { contact_id: devon.id, kind: "email", value: `devon-${marker}@example.invalid` });
await add("contact_notes", { contact_id: devon.id, text: "Synthetic note", date: now, sales_id });
await run(db.rpc("log_crm_activity", { p_event: { source: "verify", source_event_id: `routine-${marker}`, channel: "email", direction: "inbound", occurred_at: now, summary: `Devon said thanks for the update (${marker})`, contact_id: devon.id } }));
console.log({ marker, harbor: harbor.id, northside: northside.id, devon: devon.id });
SEED
```

Harbor and Northside share one group inbox, so a message from it names no single practice. Devon has a direct address and one routine reply. The note makes Today show its cards instead of the first setup steps.

Only Gmail capture can hold a message, so add the two held messages as the database owner, with the marker that the seed printed:

```sh
docker exec -i supabase_db_<project_id> psql -U postgres -v ON_ERROR_STOP=1 -v marker=<marker> <<'HELD'
insert into public.crm_match_queue (source, source_event_id, channel, direction, occurred_at, summary)
values
  ('gmail', 'reply-' || :'marker' || '-1', 'email', 'inbound', now() - interval '1 hour', 'Group inbox asked how onboarding works (' || :'marker' || ')'),
  ('gmail', 'reply-' || :'marker' || '-2', 'email', 'inbound', now() - interval '2 hours', 'Group inbox asked for a call next week (' || :'marker' || ')');
HELD
```

### Shared inbox

Run every step at 1280×800, then clean up as in Teardown, seed again and repeat at 390×844.

1. Open `http://127.0.0.1:<app_port>/#/`. Today reads `3 replies to review`. Press **Review replies**: the page is `/#/replies` and its title is `Reply review`.
2. **Needs a match** lists both group messages, each with its time and a **Match** button. **Recently matched** is empty. **Replies** lists Devon's reply with `Logged as activity`.
3. With only the keyboard, press **Match** on `Group inbox asked how onboarding works`. Focus stays visible. **Practice** is pressed. Press **Save match**: the practice and the reason are both required, and nothing is saved.
4. Choose `Harbor <marker>` as the practice. Enter `About claim 12345` as the reason and press **Save match**. The form says to leave out patient, claim and account details, and keeps the practice.
5. Change the reason to `The sender named Harbor` and press **Save match**. The message moves to **Recently matched**, which takes the focus.
6. Reload. **Recently matched** shows the message with a link to `Harbor <marker>` and `Logged as activity`, and no link to an agreement. `Group inbox asked for a call next week` is still in **Needs a match**. Devon's reply still reads `Logged as activity`.
7. Follow the link: it opens the Harbor record. Open Today again: it reads `2 replies to review`.

After step 6, read the saved state independently:

```sh
MARKER=<marker> node --env-file=.env.e2e --input-type=module <<'READ'
import { createClient } from "@supabase/supabase-js";
const { VITE_SUPABASE_URL: url, SERVICE_ROLE_KEY: key, MARKER } = process.env;
if (!["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw new Error("Local lane only");
const db = createClient(url, key, { auth: { persistSession: false } });
const run = async (query) => {
  const { data, error } = await query;
  if (error) throw error;
  return data;
};
console.log(await run(db.from("crm_activity_events").select("source_event_id, contact_id, company_id, interest, deal_id").like("source_event_id", `%${MARKER}%`).order("id")));
console.log(await run(db.from("crm_match_queue").select("source_event_id, resolved_company_id, resolved_contact_id, event_id").like("source_event_id", `%${MARKER}%`).order("id")));
console.log({ deals: (await run(db.from("deals").select("id"))).length });
READ
```

There is one event for `reply-<marker>-1`, with Harbor's id as `company_id` and a null `contact_id`. There is none for `reply-<marker>-2`, whose queue row has no resolution. The event `routine-<marker>` names Devon. Every `interest` and `deal_id` is null, and `deals` is 0.

### Explicit interest

Run every step at 1280×800, then clean up as in Teardown, seed again and repeat at 390×844. The held messages are not needed.

1. Open `http://127.0.0.1:<app_port>/#/replies`. Devon's reply in **Replies** reads `Logged as activity` and has the buttons **Mark interested** and **Meeting accepted**. It has no **Initial agreement** link.
2. Lose the next response after the server has saved it. With Playwright:

   ```js
   await page.route("**/rest/v1/rpc/log_crm_interest", async (route) => {
     await route.fetch();
     await route.abort("failed");
   }, { times: 1 });
   ```

3. With only the keyboard, press **Mark interested**. The reply shows `The interest could not be confirmed. Try again.` and a **Retry** button.
4. Press **Retry**. The reply shows `Interested`, **Initial agreement** and **Evidence**, and no buttons. The focus stays on the reply.
5. Reload. The reply still shows the same state.
6. Follow **Initial agreement**: it opens the deal `Eastgate <marker>`, in the `Initial` stage. Go back and follow **Evidence**: it opens Devon's record.

After step 5, read the saved state independently:

```sh
MARKER=<marker> node --env-file=.env.e2e --input-type=module <<'READ'
import { createClient } from "@supabase/supabase-js";
const { VITE_SUPABASE_URL: url, SERVICE_ROLE_KEY: key, MARKER } = process.env;
if (!["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw new Error("Local lane only");
const db = createClient(url, key, { auth: { persistSession: false } });
const run = async (query) => {
  const { data, error } = await query;
  if (error) throw error;
  return data;
};
console.log(await run(db.from("crm_activity_events").select("source_event_id, contact_id, interest, deal_id").eq("source_event_id", `routine-${MARKER}`)));
console.log(await run(db.from("deals").select("id, stage, contact_ids")));
for (const table of ["crm_outreach_drafts", "crm_delivery_attempts"]) {
  console.log(table, (await run(db.from(table).select("id"))).length);
}
READ
```

There is one event, with `interest` `expressed`. There is one deal, in stage `initial`, with Devon's id as its only contact and its `id` equal to the event's `deal_id`. `crm_outreach_drafts` and `crm_delivery_attempts` are both 0.

### Held meeting

A meeting with an unclear guest waits in the same list. Run every step at 1280×800, then clean up as in Teardown, seed again and repeat at 390×844. Seed as above, but hold one group email and one meeting instead of the two emails. Use the marker and the `devon` id that the seed printed:

```sh
docker exec -i supabase_db_<project_id> psql -U postgres -v ON_ERROR_STOP=1 -v marker=<marker> -v devon=<devon> <<'MEETING'
insert into public.crm_match_queue (source, source_event_id, channel, direction, occurred_at, summary)
values ('gmail', 'reply-' || :'marker' || '-1', 'email', 'inbound', now() - interval '1 hour', 'Group inbox asked how onboarding works (' || :'marker' || ')');
with item as (
  insert into public.crm_match_queue (source, source_event_id, channel, direction, occurred_at, summary, source_url)
  values ('google_calendar', 'meeting-' || :'marker' || '.series-' || :'marker' || '.account.version', 'meeting', 'outbound', now() - interval '2 hours',
    'Meeting accepted: 2027-01-05 10:00 GMT+01:00 to 2027-01-05 10:30 GMT+01:00 (Europe/Paris) (' || :'marker' || ')',
    'https://calendar.google.com/calendar/event?eid=c3ludGhldGlj')
  returning id
)
insert into crm_private.calendar_held_meetings (item_id, meeting_key, account_key, interest, guest_responses, participant_ids)
select id, 'meeting-' || :'marker', 'account', 'meeting_accepted', '[]',
  jsonb_build_array(jsonb_build_object('kind', 'contact', 'id', :devon, 'response', 'accepted'))
from item;
MEETING
```

The meeting is `outbound`, as one that the team organizes. Its link is synthetic: check its address, but do not follow it.

1. Open `http://127.0.0.1:<app_port>/#/`. Today reads `3 replies to review`: the email, the meeting and Devon's routine reply. Press **Review replies**.
2. **Needs a match** lists the group email and the meeting. The meeting shows `2027-01-05 10:00 GMT+01:00 to 2027-01-05 10:30 GMT+01:00 (Europe/Paris)` and the link **Open in Google Calendar**, whose address starts with `https://calendar.google.com/calendar/event?eid=`. The email has no such link.
3. Press **Match** on the email. It offers **Practice**, which is pressed, and **Person**. Press **Cancel**.
4. Press **Match** on the meeting. It asks for a **Person** and a reason, and has no **Practice** choice.
5. Choose `Devon Reply-<marker>`. Enter `Devon confirmed the meeting` as the reason and press **Save match**. The meeting leaves **Needs a match** and is in **Recently matched**, which takes the focus.
6. Reload. **Recently matched** shows the meeting with a link to Devon and **Open in Google Calendar**. The group email is still in **Needs a match**.
7. Follow the link to Devon. The timeline shows the meeting once, with its time and `Meeting accepted`. It also shows the agreement that the accepted meeting opened.

After step 7, run the independent read of the Shared inbox section. There is one event for the meeting, with Devon's id as `contact_id` and `interest` `meeting_accepted`. Its queue row has Devon's id as `resolved_contact_id` and that event's id as `event_id`. The group email has no event and no resolution. `deals` is 1. The read prints no event ids, so read them too:

```sh
docker exec -i supabase_db_<project_id> psql -U postgres -v ON_ERROR_STOP=1 -v marker=<marker> <<'TIMELINE'
select item.event_id, item.resolved_contact_id, entry.contact_id, entry.entry_kind, entry.interest
from public.crm_match_queue as item
join public.contact_timeline as entry using (event_id)
where item.source = 'google_calendar' and item.source_event_id like '%' || :'marker' || '%';
TIMELINE
```

It prints one row, of kind `meeting`, with Devon's id twice.

## Teardown and evidence

Keep sanitized desktop and mobile screenshots of Today, of the open form, of the refused reason, of the lost response with **Retry**, of the held meeting and its form, of Devon's timeline and of each page after its reload. Keep the output of the independent read, the fixture marker and the tested commit. Between the two sizes, delete the fixtures by marker. After the last one, discard the lane.

Deleting a queue row also deletes what calendar capture kept for its meeting.

```sh
docker exec -i supabase_db_<project_id> psql -U postgres -v ON_ERROR_STOP=1 -v marker=<marker> <<'CLEAN'
delete from public.crm_match_queue where source_event_id like '%' || :'marker' || '%';
delete from public.crm_activity_events where source_event_id like '%' || :'marker' || '%';
delete from public.deals where contact_ids && array(select id from public.contacts where last_name = 'Reply-' || :'marker');
delete from public.contacts where last_name = 'Reply-' || :'marker';
delete from public.companies where name like '% ' || :'marker';
CLEAN
```
