# Capture parity

This journey replays synthetic Gmail and Calendar items through the real `google-sync` handler, twice. It checks that each item is captured once, in the right direction, that an ambiguous sender stays unresolved, and that nothing arrives after a disconnect. It then checks that no private detail of any item reaches the screens or the database.

**Live Google acceptance: PENDING.** This journey never contacts Google. See [Live acceptance](#live-acceptance).

## Source paths

- `supabase/functions/google-sync/index.ts`
- `supabase/functions/_shared/googleSync.ts`, `gmailCapture.ts`, `gmailCaptureStore.ts`, `calendarCapture.ts`, `calendarCopies.ts`, `calendarGuestList.ts`, `matchActivity.ts`
- `public.contact_timeline` in `supabase/schemas/03_views.sql`
- `src/components/atomic-crm/dashboard/ReplyReview.tsx`, `InterestedReplies.tsx`
- `src/components/atomic-crm/activity/TimelineEntry.tsx`
- `src/components/atomic-crm/settings/GoogleConnections.tsx`
- `scripts/fixtures/googleReplay.ts`
- `e2e/googleCapture.spec.ts`

## How to get to it

Setup: a fresh isolated lane from the skill's Launch section, on slot 0. Simulated consent needs ports 5175 and 54341, so report BLOCKED on another slot. This must print `4`. If it does not, report BLOCKED.

```sh
grep -cE '^(GOOGLE_CONNECT_MODE=test|GOOGLE_DESIGNATED_ACCOUNTS=sales@example\.invalid,events@example\.invalid|GOOGLE_ALLOWED_REDIRECT_URIS=http://127\.0\.0\.1:5175/,.*|GOOGLE_OAUTH_AUTH_URL=http://127\.0\.0\.1:54341/.*)$' supabase/functions/.env
```

Run the clean-up in Teardown, then this seed from the checkout, before each screen size:

```sh
mkdir -p test-results/capture-parity
node --env-file=.env.e2e --input-type=module > test-results/capture-parity/seed.json <<'SEED'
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
const password = "synthetic-password";
const at = new Date().toISOString();
const member = async (role, first_name, app_metadata = {}) => {
  const id = crypto.randomUUID();
  const email = `${role}-${marker}@example.invalid`;
  await run(db.from("user_invitations").insert({ user_id: id }));
  await run(db.auth.admin.createUser({ id, email, password, email_confirm: true, user_metadata: { first_name, last_name: `Member-${marker}` }, app_metadata }));
  return run(db.from("sales").select("id, email").eq("user_id", id).single());
};
const approver = await member("approver", "Avery", { crm_role: "approver" });
const ordinary = await member("ordinary", "Olive");
const sales_id = approver.id;
const { id: company_id } = await add("companies", { name: `Harbor ${marker}`, sales_id });
const doctor = async (first_name, mailbox) => {
  const { id } = await add("contacts", { first_name, last_name: `Capture-${marker}`, title: "Dermatology", company_id, sales_id, first_seen: at, last_seen: at, tags: [], avatar: {}, email_jsonb: [], phone_jsonb: [] });
  await add("contact_channels", { contact_id: id, kind: "email", value: `${mailbox}-${marker}@example.invalid` });
  return id;
};
const jordan = await doctor("Jordan", "jordan");
const blake = await doctor("Blake", "group");
const casey = await doctor("Casey", "group");
await add("contact_notes", { contact_id: jordan, text: "Synthetic note", date: at, sales_id });
console.log(JSON.stringify({ marker, at, password, approver: approver.email, ordinary: ordinary.email, jordan, blake, casey }));
SEED
cat test-results/capture-parity/seed.json
```

Blake and Casey share one address, so an email from it names no single person. The note makes Today show its cards instead of the first setup steps. `<marker>` and `<at>` below are the seed's values.

The replay command signs in as the seeded approver and runs the committed handler against the lane's database. Only the provider is synthetic. It prints the handler's reports and the number of provider reads, never an item:

```sh
node --env-file=.env.e2e scripts/fixtures/googleReplay.ts <marker> <at>
```

Each run sends the same items:

- an email to Jordan, and Jordan's reply in the same thread
- a meeting that Jordan accepted, two days after `<at>`, then its newer version, three days after `<at>`
- an email from the address that Blake and Casey share
- an email from an unknown sender, and a private meeting with Jordan

`--late` adds a new email from Jordan and a new meeting. Every snippet, body, attachment, meeting description and location, and the title of the private meeting holds a private detail that starts with `SENTINEL-<marker>`. So does the unknown sender's address, in lower case. Jordan's reply has the subject `Re: Intro call` and the email from the shared address has `Onboarding questions`. Every other subject names a patient and holds a private detail, so the capture leaves it out.

This independent read checks direction and subjects. It signs in as the ordinary member:

```sh
node --env-file=.env.e2e --input-type=module <<'READ'
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
const { VITE_SUPABASE_URL: url, VITE_SB_PUBLISHABLE_KEY: key } = process.env;
if (!["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw new Error("Local lane only");
const { ordinary, password, jordan, blake, casey } = JSON.parse(readFileSync("test-results/capture-parity/seed.json", "utf8"));
const db = createClient(url, key, { auth: { persistSession: false } });
const run = async (query) => {
  const { data, error } = await query;
  if (error) throw error;
  return data;
};
await run(db.auth.signInWithPassword({ email: ordinary, password }));
const timeline = (ids) => run(db.from("contact_timeline").select("event_id, entry_kind, direction, occurred_at, subject, summary, interest").in("contact_id", ids).in("entry_kind", ["email", "meeting"]).order("occurred_at"));
console.log("jordan", await timeline([jordan]));
console.log("blake and casey", await timeline([blake, casey]));
console.log("queue", await run(db.from("crm_match_queue").select("id, direction, subject, summary, resolved_at")));
console.log("deals", await run(db.from("deals").select("id, stage, contact_ids")));
READ
```

### Replay twice

Run every step of this section and the next at 1280×800, then clean up, seed again and repeat both at 390×844 in a new browser context.

1. Sign in as the approver and open `http://127.0.0.1:5175/#/settings`. Press **Connect** on `sales@example.invalid`, then **Allow** on the simulated consent page. It reads `Connected`.
2. Run the replay command. `gmail` is `completed` with 4 items, `calendar` is `completed` with 3 items, and `providerReads` is 2.
3. Run the independent read and keep its output. Jordan has four entries: an `outbound` email, an `inbound` email, and two `outbound` meeting entries. The `inbound` email has the subject `Re: Intro call`, and the other three have a null `subject`. The newest entry has the later meeting date. Blake and Casey have none. The queue has one `inbound` email with the subject `Onboarding questions` and a null `resolved_at`. There is one deal, because Jordan accepted a meeting.
4. Run the same replay command again, then the read. The replay output and the read are both unchanged, with the same ids. The second run delivered the first meeting date again, after the newer one, and it did not come back.
5. Open `http://127.0.0.1:5175/#/replies`. **Replies** lists Jordan's reply once, as `Re: Intro call. Received a reply in a sales email thread`. **Needs a match** lists `Onboarding questions. Received a sales email` once, with a **Match** button. Do not match it. Nothing on the page names the unknown sender or the private meeting.
6. Open `http://127.0.0.1:5175/#/contacts/<jordan>/show`, with the seed's `jordan` id. In the timeline, the inbound email reads `Re: Intro call. Received a reply in a sales email thread`, with the subject first in medium weight (`font-weight` 500). The sent email reads only `Sent a sales email`. Neither shows any message text, and the page does not scroll sideways.
7. Open `http://127.0.0.1:5175/#/`. Today reads `2 replies to review`. At 1280×800, **Interested replies** also lists Jordan's accepted meeting once. It shows the first meeting date, because the acceptance belongs to the first version. The phone version of Today has no such card.

Capture logs one entry for each change of a meeting, so two versions give two entries. A shared address is only on an email here: a meeting with a shared guest address waits in the match queue as one item, while the rest of its page is captured and the calendar moves to its next checkpoint, as `supabase/functions/google-sync/index.test.ts` expects.

### Disconnect

1. Open `http://127.0.0.1:5175/#/settings` and press **Disconnect** on `sales@example.invalid`. It reads `Disconnected`.
2. Replay with the two new items. Both sources are `failed` with `disconnected`, and `providerReads` is 0:

    ```sh
    node --env-file=.env.e2e scripts/fixtures/googleReplay.ts <marker> <at> --late
    ```

3. Run it again within 60 seconds. Both sources are `skipped`, because they are backing off, and `providerReads` is 0.
4. Run the independent read. It is the same as in the previous section: the timeline, queue and deals have nothing new.
5. Reload `/#/settings`, `/#/`, `/#/replies` and `/#/contacts/<jordan>/show`, with the seed's `jordan` id. Save the content of each page, such as Playwright's `page.content()`, to its own `.html` file in `test-results/capture-parity/`. Save every text output that you keep there too.
6. Dump the lane's data and search all of these files for the private details, in plain text and in base64:

    ```sh
    docker exec supabase_db_atomic-crm-e2e pg_dump -U postgres --data-only postgres > test-results/capture-parity/dump.sql
    node --input-type=module <<'SEARCH'
    import { readFileSync, readdirSync } from "node:fs";
    import { buildItems, findSentinels } from "./scripts/fixtures/googleReplay.ts";
    const folder = "test-results/capture-parity";
    const { marker, at } = JSON.parse(readFileSync(`${folder}/seed.json`, "utf8"));
    const sent = findSentinels(marker, JSON.stringify(buildItems({ marker, at, isLate: true })));
    console.log(`sent items: ${sent.length} forms`);
    let leaks = 0;
    for (const name of readdirSync(folder).filter((name) => /\.(html|json|sql|txt)$/.test(name))) {
      const text = readFileSync(`${folder}/${name}`, "utf8");
      const found = findSentinels(marker, text).length;
      leaks += found;
      console.log(`${name}: ${found} private forms, marker ${text.includes(marker) ? "found" : "absent"}`);
    }
    if (sent.length === 0 || leaks > 0) process.exitCode = 1;
    SEARCH
    ```

    The sent items have at least one form, and every file has 0. The marker is found in `dump.sql`, which shows that the search can find text there. Look over the screenshots for private details too.

## Live acceptance

Live Google acceptance is **PENDING**. Report it as pending, never as passed. A consented test needs:

- a real provider reader: the deployed `google-sync` function has none and reads nothing
- a designated Google account
- Max's explicit consent

## Teardown and evidence

Keep sanitized desktop and mobile screenshots of **Reply review**, Jordan's timeline and Today after the second replay, and of the disconnected account. Also keep the replay output, the independent reads, the search result, the fixture marker and the tested commit. Delete `test-results/capture-parity/dump.sql`, `seed.json` and the saved pages, and discard the lane after the last size.

Message and meeting ids are stored as hashes, so the rows cannot be deleted by marker. This clears every captured row and Google connection of the disposable lane, including the account registry, which keeps the person who last connected each account. Without that, a new seed's approver cannot connect an account that an earlier approver left connected. Campaign people lose their assigned account first, because a registry row that one points at cannot be deleted. Run it before each seed:

```sh
docker exec -i supabase_db_atomic-crm-e2e psql -U postgres -v ON_ERROR_STOP=1 <<'CLEAN'
delete from public.crm_match_queue;
delete from public.crm_activity_events;
delete from public.deals;
delete from crm_private.gmail_message_copies;
delete from crm_private.gmail_held_participants;
delete from public.crm_meetings;
delete from public.crm_calendar_copies;
delete from crm_private.calendar_guest_lists;
delete from public.crm_google_sync_cursors;
update public.crm_campaign_people set assigned_account_id = null where assigned_account_id is not null;
delete from public.crm_google_accounts;
delete from vault.secrets where name like 'crm\_google\_%';
CLEAN
```

`e2e/googleCapture.spec.ts` is the automated regression for this journey. It deletes the lane's accounts and captured rows, so run it on another lane, never on the one you are observing.
