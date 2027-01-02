# Approval queue

## Source paths

- `src/components/atomic-crm/dashboard/ApprovalsSplit.tsx`, `ApprovalQueue.tsx`, `ApprovalFilters.tsx`, `ApprovalDetail.tsx`, `ApprovalDetailMobile.tsx`
- `src/components/atomic-crm/providers/supabase/approval-queue.ts`, `approval-filters.ts`
- `src/components/atomic-crm/root/CRM.tsx`
- `public.create_outreach_draft`, `public.revise_outreach_draft`, `public.get_outreach_decision_access` and `public.decide_outreach_draft` in `supabase/schemas/02_functions.sql`
- `e2e/approval-queue.spec.ts`, `e2e/approval-filters.spec.ts`

## How to get to it

Setup: a fresh isolated lane from the skill's Launch section. `factory-setup.sh` and `factory-boot.sh` print the lane's `app_port`, `api_port` and `project_id`. Use them for `<app_port>`, `<api_port>` and `<project_id>` below: 5175, 54341 and `atomic-crm-e2e` on slot 0. On a shifted lane slot, run `export VITE_SUPABASE_URL=http://127.0.0.1:<api_port>` first. No menu links to the queue yet, so open the address.

Run this seed from the checkout before each screen size. It makes a new fixture run with the approver `Avery Approver`, the preparer `Taylor Teammate` and no drafts. Members only see the drafts of their own run, so each seed starts from an empty queue. The extra `Bootstrap Member` keeps the app on the sign-in form.

```sh
mkdir -p test-results
node --env-file=.env.e2e --input-type=module > test-results/approval-queue-seed.json <<'SEED'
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
const run_id = `approval-queue-${marker}`;
const member = async (first_name, last_name, fixture_run_id, app_metadata) => {
  const id = crypto.randomUUID();
  const email = `${first_name.toLowerCase()}-${marker}@example.invalid`;
  await run(db.from("user_invitations").insert({ user_id: id }));
  await run(db.auth.admin.createUser({ id, email, password, email_confirm: true, user_metadata: { first_name, last_name }, app_metadata }));
  return run(db.from("sales").update({ fixture_run_id }).eq("user_id", id).select("id, email").single());
};
await run(db.from("fixture_runs").insert({ run_id }));
await member("Bootstrap", "Member", null);
const taylor = await member("Taylor", "Teammate", run_id);
const avery = await member("Avery", "Approver", run_id, { crm_role: "approver" });
console.log(JSON.stringify({ marker, password, taylor, avery }, null, 2));
SEED
```

Run steps 1 to 11 at 1280×800, then seed again and repeat them at 390×844, each time in a new browser context. Record browser requests from the start, in every context.

1. Open `http://127.0.0.1:<app_port>/#/approvals` and sign in as `avery` from the seed file. The page reads `No drafts are waiting for approval`, and there is no **Decided** section.
2. Add the drafts through Taylor's own API session. The command prints four drafts, A to D in this order, with the exact text of each recipient. A, B and D have one recipient. C has two.

   ```sh
   node --env-file=.env.e2e --input-type=module > test-results/approval-queue-drafts.json <<'DRAFTS'
   import { readFileSync } from "node:fs";
   import { createClient } from "@supabase/supabase-js";
   const { VITE_SUPABASE_URL: url, VITE_SB_PUBLISHABLE_KEY: key } = process.env;
   if (!["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw new Error("Local lane only");
   const { marker, password, taylor } = JSON.parse(readFileSync("test-results/approval-queue-seed.json", "utf8"));
   const api = createClient(url, key, { auth: { persistSession: false } });
   const run = async (query) => {
     const { data, error } = await query;
     if (error) throw error;
     return data;
   };
   await run(api.auth.signInWithPassword({ email: taylor.email, password }));
   const sales_id = taylor.id;
   const now = new Date().toISOString();
   const company = await run(api.from("companies").insert({ name: `Approval Clinic ${marker}`, sales_id }).select("id").single());
   const contact = (first_name) =>
     run(api.from("contacts").insert({ first_name, last_name: `Prospect-${marker}`, company_id: company.id, sales_id, first_seen: now, last_seen: now, tags: [], email_jsonb: [], phone_jsonb: [] }).select("id, first_name").single());
   const [jordan, morgan] = [await contact("Jordan"), await contact("Morgan")];
   const write = ({ id, first_name }, topic) => ({
     contact_id: id,
     recipient_address: `${first_name.toLowerCase()}-${marker}@example.invalid`,
     subject: `${topic} for ${first_name}`,
     body: `Hello ${first_name},\n\nThis is the full synthetic ${topic.toLowerCase()} text.\n\nLast line for ${first_name}.`,
   });
   const drafts = [];
   for (const recipients of [[write(jordan, "Intro")], [write(morgan, "Follow-up")], [write(jordan, "Joint update"), write(morgan, "Joint update")], [write(jordan, "Reminder")]]) {
     const draft = await run(api.rpc("create_outreach_draft", { p_draft: { channel: "email", recipients } }).single());
     drafts.push({ ...draft, recipients });
   }
   console.log(JSON.stringify(drafts, null, 2));
   DRAFTS
   ```

3. Reload. **Pending** lists four drafts: three read `1 recipient` and C reads `2 recipients`. Each reads `Version 1, prepared by Taylor Teammate at` and the time. At 1280×800 the first one, D, is open beside the queue and its row is highlighted.
4. Open each draft with only the keyboard: Tab to it, then press Enter. Focus stays visible. The page opens `/#/approvals/<draft_id>`. The header reads `Version 1, prepared by Taylor Teammate at` and the time, and names no decision. On desktop **Recipients** lists every address in full. On mobile one card shows one recipient at a time, headed `Recipient 1 of 2` on C and `Recipient` on the others. **Message** shows the full subject and body of the first recipient from `test-results/approval-queue-drafts.json`, down to the `Last line for` sentence. On C, **Next recipient** and **Previous recipient** reach the message of the other recipient with the keyboard. **Approve** and **Reject** are visible. On C they read **Approve all 2 recipients** and **Reject all 2 recipients**. On desktop the queue stays beside the draft. On mobile, **Approve** and **Reject** stay above the tab bar while the message scrolls to its last line. Go back with the keyboard, using **Back to approvals**: the queue shows the same place as before.
5. Decide A, B and C with only the keyboard. Open each draft, read its texts, type the reason in **Reason (optional)** and press the button. One line replaces the reason and the buttons: `You approved version 1. Any edit needs a new decision.` for A, `You rejected version 1. Any edit needs a new decision.` for B and `You approved version 1 for all 2 recipients. Any edit needs a new decision.` for C. Focus moves to the draft header, which names the decision. On desktop the draft moves to **Decided** in the queue and stays open. No other draft opens by itself.

   | Draft | Button | Reason |
   | --- | --- | --- |
   | A, Jordan | **Approve** | `Checked the synthetic intro` |
   | B, Morgan | **Reject** | `The synthetic follow-up is too early` |
   | C, both | **Approve all 2 recipients** | `Checked both synthetic texts` |

6. Open `/#/approvals` and reload. **Decided** lists A `Approved`, B `Rejected` and C `Approved`, each with `Approved by Avery Approver` or `Rejected by Avery Approver` and the time. **Pending** lists only D. Open each decided draft: the header reads `Version 1 was approved by Avery Approver` or `Version 1 was rejected by Avery Approver` with the time and the reason, and there is no `You approved` or `You rejected` line and no button to approve or reject.
7. Read the saved rows with the service role. This writes a helper that steps 8 and 9 use too.

   ```sh
   cat > test-results/approval-queue-check.mjs <<'CHECK'
   import { readFileSync } from "node:fs";
   import { createClient } from "@supabase/supabase-js";
   const { VITE_SUPABASE_URL: url, VITE_SB_PUBLISHABLE_KEY: publishableKey, SERVICE_ROLE_KEY: serviceKey } = process.env;
   if (!["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw new Error("Local lane only");
   const read = (name) => JSON.parse(readFileSync(`test-results/approval-queue-${name}.json`, "utf8"));
   const { avery, taylor, password } = read("seed");
   const drafts = read("drafts");
   const { draft_id, revision_id, content_hash, recipients } = drafts[3];
   const connect = (key) => createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
   const run = async (query) => {
     const { data, error } = await query;
     if (error) throw error;
     return data;
   };
   const signInTaylor = async () => {
     const api = connect(publishableKey);
     await run(api.auth.signInWithPassword({ email: taylor.email, password }));
     return api;
   };
   const commands = {
     decideAsTaylor: async () => {
       const api = await signInTaylor();
       const { data, error } = await api.rpc("decide_outreach_draft", { p_draft_id: draft_id, p_revision_id: revision_id, p_content_hash: content_hash, p_decision: "approved" });
       return { data, hint: error?.hint };
     },
     revise: async () => {
       const api = await signInTaylor();
       const p_recipients = recipients.map((recipient) => ({ ...recipient, body: "This is the second synthetic version." }));
       return run(api.rpc("revise_outreach_draft", { p_draft_id: draft_id, p_expected_revision_id: revision_id, p_recipients }));
     },
     audit: async () => {
       const db = connect(serviceKey);
       const rows = (table, columns, id) => run(db.from(table).select(columns).eq("draft_id", id).order("id"));
       const report = await Promise.all(drafts.map(async (draft, index) => ({
         draft: "ABCD"[index],
         firstRevisionId: draft.revision_id,
         decisions: await rows("crm_outreach_approval_decisions", "revision_id, recipient_count, decision, reason, decider_sales_id, decided_at", draft.draft_id),
         revisions: await rows("crm_outreach_draft_revisions", "id, revision_number, actor_type, actor_sales_id, prepared_at", draft.draft_id),
         deliveryAttempts: (await rows("crm_delivery_attempts", "id", draft.draft_id)).length,
       })));
       return { averyId: avery.id, taylorId: taylor.id, report };
     },
   };
   console.log(JSON.stringify(await commands[process.argv[2]](), null, 2));
   CHECK
   node --env-file=.env.e2e test-results/approval-queue-check.mjs audit
   ```

   A, B and C each have one decision, with the reason from step 5, `decider_sales_id` equal to `averyId` and `revision_id` equal to `firstRevisionId`. C has `recipient_count: 2`. D has no decision. Every draft has `deliveryAttempts: 0`.
8. In a second browser context, open `/#/approvals` and sign in as `taylor` from the seed file. Open D, which is still undecided. It shows the full text and names no decision, with no **Reason** field and no button to approve or reject. In their place it reads `You cannot decide this draft. Only a designated approver who did not prepare it can.` Then try the decision through Taylor's API session. It prints `"hint": "crm_approval_forbidden"`, so the server refuses it too.

   ```sh
   node --env-file=.env.e2e test-results/approval-queue-check.mjs decideAsTaylor
   ```

9. As Avery, open D and leave it open. Change it from Taylor's session:

   ```sh
   node --env-file=.env.e2e test-results/approval-queue-check.mjs revise
   ```

   The open page keeps the first text. Press **Approve**. An orange banner reads `This draft changed after you opened it. Nothing was approved or sent. Review the new version.`, that message has the focus, and the buttons to decide are gone. Press **Load the new version**: the page shows `Version 2`, `This is the second synthetic version.` and **Approve** and **Reject** again. Do not decide.
10. Run the `audit` command from step 7 again. D has no decision, revisions 1 and 2 both have `actor_sales_id` equal to `taylorId`, and `deliveryAttempts` is 0 for A to D. A, B and C are unchanged.
11. Go back to `/#/approvals`. Block requests to `/rest/v1/crm_outreach_approval_state` in the browser and reload. After the automatic retries, about ten seconds, the page shows `Approvals could not be loaded.` and **Retry**, not the empty queue. Unblock them and press **Retry**: the drafts come back. Then open `/#/approvals/999999999`: it reads `This draft does not exist or you cannot see it.`
12. List the recorded requests. The only host is 127.0.0.1, and none goes to `/functions/v1/google-delivery`.

## Self-approval

An approver can approve a draft they wrote only when it sends from their own connected inbox. Run this at 1280×800, then seed again and repeat it at 390×844, each time in a new browser context. Record browser requests as above. Seed a fresh run first, with the seed command of the first section.

Give Avery and Taylor a synthetic connected inbox, with `<marker>` from the seed file. They hold no Google credential:

```sh
docker exec supabase_db_<project_id> psql -U postgres -v ON_ERROR_STOP=1 -c "insert into public.crm_google_accounts (account_id, account_email, owner_sales_id, capabilities, status, connected_at, fixture_run_id) select encode(sha256(convert_to(email, 'UTF8')), 'hex'), email, id, '{https://www.googleapis.com/auth/gmail.send}', 'connected', now(), fixture_run_id from public.sales where email in ('avery-<marker>@example.invalid', 'taylor-<marker>@example.invalid')"
```

Then prepare four drafts through Avery's own API session. Taylor, who is not an approver, revises the last one.

```sh
node --env-file=.env.e2e --input-type=module > test-results/approval-queue-own-drafts.json <<'OWN'
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
const { VITE_SUPABASE_URL: url, VITE_SB_PUBLISHABLE_KEY: key } = process.env;
if (!["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw new Error("Local lane only");
const { marker, password, avery, taylor } = JSON.parse(readFileSync("test-results/approval-queue-seed.json", "utf8"));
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
const [asAvery, asTaylor] = [await signIn(avery), await signIn(taylor)];
const inboxOf = ({ email }) => createHash("sha256").update(email).digest("hex");
const now = new Date().toISOString();
const { id: contact_id } = await run(asAvery.from("contacts").insert({ first_name: "Jordan", last_name: `Prospect-${marker}`, sales_id: avery.id, first_seen: now, last_seen: now, tags: [], email_jsonb: [], phone_jsonb: [] }).select("id").single());
const write = (subject) => [{ contact_id, recipient_address: `jordan-${marker}@example.invalid`, subject, body: `Full synthetic text of ${subject}.` }];
const prepare = async (subject, sender_account_id) => ({
  subject,
  ...(await run(asAvery.rpc("create_outreach_draft", { p_draft: { channel: "email", recipients: write(subject), sender_account_id } }).single())),
});
const drafts = [
  await prepare("Own inbox", inboxOf(avery)),
  await prepare("Taylor inbox", inboxOf(taylor)),
  await prepare("No inbox", null),
  await prepare("Shared work", inboxOf(avery)),
];
const { draft_id, revision_id } = drafts[3];
const p_recipients = write("Shared work").map((recipient) => ({ ...recipient, body: "This is the second synthetic version." }));
await run(asTaylor.rpc("revise_outreach_draft", { p_draft_id: draft_id, p_expected_revision_id: revision_id, p_recipients }));
console.log(JSON.stringify(drafts, null, 2));
OWN
```

Open `/#/approvals` and sign in as `avery`.

1. Open `Own inbox`. The decision area reads `You wrote this draft. You can approve it because it sends from your own inbox.`, with **Approve** and **Reject**.
2. Press **Approve**. The decision area reads `You approved version 1 of your own draft. Any edit needs a new decision.`
3. Reload. The header reads `You approved your own draft (version 1) at` and the time. In **Decided**, the row reads `You approved your own draft,` and the time. On mobile, go back to the queue to see it.
4. Open `Taylor inbox`, then `No inbox`. Each reads `You wrote this draft, and it does not send from your own connected inbox. Another approver must decide.`, with no **Reason** field and no button to approve or reject.
5. Open `Shared work`. It reads `Another teammate also prepared a version of this draft. Another approver must decide.`, with no **Reason** field and no button to approve or reject.
6. In a second browser context, sign in as `taylor` and open `Own inbox`. The header reads `Avery Approver approved their own draft (version 1) at` and the time.
7. Read the saved rows. Only `Own inbox` has a decision, `approved` with `is_self_approval` true, and `attempts` is 0 for all four.

   ```sh
   docker exec supabase_db_<project_id> psql -U postgres -v ON_ERROR_STOP=1 -c "select draft.id, decision.decision, decision.is_self_approval, (select count(*) from public.crm_delivery_attempts where draft_id = draft.id) as attempts from public.crm_outreach_drafts as draft left join public.crm_outreach_approval_decisions as decision on decision.draft_id = draft.id where draft.fixture_run_id = 'approval-queue-<marker>' order by draft.id"
   ```

## Filters in the side menu

Desktop only: phones have no side menu. Seed again as above, for a fresh run. Then add the second preparer and the drafts. The command makes `Pat Preparer`, prepares six drafts and has Avery reject two of them, one of Taylor's and one of Pat's.

```sh
node --env-file=.env.e2e --input-type=module <<'FILTERS'
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
const { VITE_SUPABASE_URL: url, VITE_SB_PUBLISHABLE_KEY: key, SERVICE_ROLE_KEY: serviceKey } = process.env;
if (!["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw new Error("Local lane only");
const { marker, password, taylor, avery } = JSON.parse(readFileSync("test-results/approval-queue-seed.json", "utf8"));
const connect = (apiKey) => createClient(url, apiKey, { auth: { persistSession: false } });
const run = async (query) => {
  const { data, error } = await query;
  if (error) throw error;
  return data;
};
const signIn = async (email) => {
  const api = connect(key);
  await run(api.auth.signInWithPassword({ email, password }));
  return api;
};
const db = connect(serviceKey);
const id = crypto.randomUUID();
const email = `pat-${marker}@example.invalid`;
await run(db.from("user_invitations").insert({ user_id: id }));
await run(db.auth.admin.createUser({ id, email, password, email_confirm: true, user_metadata: { first_name: "Pat", last_name: "Preparer" } }));
await run(db.from("sales").update({ fixture_run_id: `approval-queue-${marker}` }).eq("user_id", id));
const [asTaylor, asPat, asAvery] = [await signIn(taylor.email), await signIn(email), await signIn(avery.email)];
const sales_id = taylor.id;
const now = new Date().toISOString();
const company = await run(asTaylor.from("companies").insert({ name: `Filter Clinic ${marker}`, sales_id }).select("id").single());
const contacts = await run(asTaylor.from("contacts").insert(["Jordan", "Morgan"].map((first_name) => ({ first_name, last_name: `Prospect-${marker}`, company_id: company.id, sales_id, first_seen: now, last_seen: now, tags: [], email_jsonb: [], phone_jsonb: [] }))).select("id"));
const prepare = (api, subject, scopes = ["direct"]) =>
  run(api.rpc("create_outreach_draft", { p_draft: { channel: "email", recipients: scopes.map((channel_scope, index) => ({
    contact_id: contacts[index].id,
    channel_scope,
    company_id: channel_scope === "shared" ? company.id : null,
    recipient_address: `prospect-${index}-${marker}@example.invalid`,
    subject,
    body: `Full synthetic text of ${subject}.`,
  })) } }).single());
const reject = ({ draft_id, revision_id, content_hash }) =>
  run(asAvery.rpc("decide_outreach_draft", { p_draft_id: draft_id, p_revision_id: revision_id, p_content_hash: content_hash, p_decision: "rejected" }));
await reject(await prepare(asTaylor, "Taylor rejected"));
await reject(await prepare(asPat, "Pat rejected"));
await prepare(asPat, "Pat clinic update", ["shared", "direct"]);
await prepare(asPat, "Pat pending");
await prepare(asTaylor, "Taylor pair", ["direct", "direct"]);
await prepare(asTaylor, "Taylor pending");
console.log("filter_seed=PASS");
FILTERS
```

At 1280×800, open `/#/approvals` in a new browser context and sign in as `avery`.

1. The side menu shows **Filter drafts**: **Decision** with `Pending 4`, `Approved` and `Rejected`, **Prepared by** with `Me`, `Pat Preparer` and `Taylor Teammate`, and **Recipients** with `Includes a shared inbox` and `More than one person`. The queue shows **Pending** and **Decided**, with `Taylor pending` open.
2. Choose **Rejected**. Only `Pat rejected` and `Taylor rejected` show, under **Decided**. There is no **Pending** section, `Taylor pending` stays open beside the queue and the **Approvals** badge in the main menu still reads 4.
3. Add **Pat Preparer**. Only `Pat rejected` is left, and the heading shows `Clear 2`.
4. Reload. The same draft is listed and both options are still highlighted.
5. Press `Clear 2`. **Pending** lists four drafts and **Decided** two.
6. Choose **Includes a shared inbox**: only `Pat clinic update` shows. Choose it again to remove it, then choose **More than one person**: `Taylor pair` and `Pat clinic update` show. Remove it.
7. Choose **Approved**, then **Me**. The queue column reads `No drafts match these filters`. Press **Clear filters** there: **Pending** and **Decided** return.
8. Open `Taylor pending` and press **Approve**. It moves to **Decided** and stays open, and the badge drops to 3.

## Teardown and evidence

Keep sanitized desktop and mobile screenshots of the empty queue, the four pending drafts, the two-recipient draft with its buttons, the Decided section after the reload, the header of a decided draft, the teammate's view of D, the stale refusal, version 2, the load error, the two filtered queues, the no-match message, and the own draft before and after its approval and with each refusal. Also keep both `audit` outputs, the `decideAsTaylor` output, the request list, the fixture marker and the tested commit. Delete `test-results/approval-queue-seed.json`, `test-results/approval-queue-drafts.json`, `test-results/approval-queue-own-drafts.json` and `test-results/approval-queue-check.mjs`, then discard the lane: drafts and decisions cannot be deleted. The Playwright fixtures reset data, so run `e2e/approval-queue.spec.ts` and `e2e/approval-filters.spec.ts` in a separate test instance from the observation session.
