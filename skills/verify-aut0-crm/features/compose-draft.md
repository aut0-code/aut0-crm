# Compose draft

This journey composes, reviews, saves and revises an outreach draft on the record page, and checks the contact restrictions that a draft must respect. Nothing is ever delivered.

## Source paths

- `src/components/atomic-crm/contacts/ContactShow.tsx`, `ContactShowMobile.tsx`, `ContactHeader.tsx`, `ContactAside.tsx`, `ContactPersonalInfo.tsx`, `ContactRestrictions.tsx`, `useContactOutreach.ts`, `OutreachDraft.tsx`, `OutreachDraftEditor.tsx`, `OutreachDraftPreview.tsx`, `useOutreachDrafts.ts`
- `src/components/atomic-crm/providers/supabase/compose-draft.ts`, `campaign-sending.ts` (`fetchCampaignSending`)
- `supabase/schemas/02_functions.sql` (`create_outreach_draft`, `revise_outreach_draft`, `decide_outreach_draft`)
- `supabase/schemas/14_campaigns.sql` (`get_campaign_sending`)
- `supabase/schemas/03_views.sql` (`contact_outreach_eligibility`, `crm_outreach_approval_state`, `email_reply_matches`)
- `e2e/compose-draft.spec.ts`

## How to get to it

Setup: a fresh isolated lane from the skill's Launch section. `factory-setup.sh` and `factory-boot.sh` print the lane's `app_port` and `api_port`. Use them for `<app_port>` and `<api_port>` below: 5175 and 54341 on slot 0, 5176 and 54361 on slot 1. Open `http://127.0.0.1:<app_port>/` and sign up a synthetic operator with a unique address at example.invalid. Then seed the fixtures from the checkout. On a shifted lane slot, run `export VITE_SUPABASE_URL=http://127.0.0.1:<api_port>` first.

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
const provider = (first_name, company_id, email_jsonb = [], phone_jsonb = []) =>
  add("contacts", { first_name, last_name: `Draft-${marker}`, title: "Dermatology", company_id, sales_id, first_seen: now, last_seen: now, tags: [], avatar: {}, email_jsonb, phone_jsonb });
const listed = (name, number) => [
  [{ email: `${name}-${marker}@example.invalid`, type: "Work" }],
  [{ number, type: "Work" }],
];
const harbor = await practice("Harbor");
const northside = await practice("Northside");
const eastgate = await practice("Eastgate");
const westfield = await practice("Westfield");
await provider("Avery", harbor.id);
await provider("Blake", harbor.id);
const casey = await provider("Casey", northside.id, ...listed("casey", "+1 555 010 0199"));
await provider("Devon", eastgate.id, ...listed("devon", "+1 555 010 0142"));
await provider("Emery", westfield.id, ...listed("emery", "+1 555 010 0143"));
await add("contact_channels", { company_id: harbor.id, kind: "email", value: `office-${marker}@example.invalid` });
await run(db.from("contact_restrictions").insert({ contact_id: casey.id, source: "manual", reason_code: "requested" }));

const member = async (role, app_metadata) => {
  const account = { email: `${role}-${marker}@example.invalid`, password: `synthetic-${marker}` };
  const id = crypto.randomUUID();
  await run(db.from("user_invitations").insert({ user_id: id }));
  const { error } = await db.auth.admin.createUser({
    id,
    ...account,
    email_confirm: true,
    user_metadata: { first_name: "Synthetic", last_name: role },
    app_metadata,
  });
  if (error) throw error;
  return account;
};
const agent = await member("agent", { actor_type: "agent", crm_role: "agent" });
const approver = await member("approver", { crm_role: "approver" });
console.log({ marker, agent, approver, contacts: await run(db.from("contacts").select("id, first_name").like("last_name", `%${marker}`)) });
SEED
```

Then give the approver a synthetic connected inbox, with the `<marker>` that the seed printed and the `project_id` that `factory-boot.sh` printed. It holds no Google credential. The operator and the agent stay without an inbox:

```sh
docker exec supabase_db_<project_id> psql -U postgres -v ON_ERROR_STOP=1 -c "insert into public.crm_google_accounts (account_id, account_email, owner_sales_id, capabilities, status, connected_at, fixture_run_id) select encode(sha256(convert_to(email, 'UTF8')), 'hex'), email, id, '{https://www.googleapis.com/auth/gmail.send}', 'connected', now(), fixture_run_id from public.sales where email = 'approver-<marker>@example.invalid' returning account_id, account_email"
```

Keep the printed `account_id`: it is the sender of the approver's drafts.

Avery and Blake are two doctors who share the Harbor inbox. Casey asked not to be contacted and works in a separate practice, because a restriction also blocks the channels of the contact's practice. Devon and Emery are reachable, each in their own practice. The empty `avatar` keeps the database from looking one up on a remote host.

Open each record at `http://127.0.0.1:<app_port>/#/contacts/<id>/show`, with the ids that the seed printed. Run every step at 1280×800, beside the record, and at 390×844, in the **Details** tab. At 390×844, **Compose draft** and **Call** stay above the tabs on every tab. At 1280×800 the column shows **Reach**, then **Outreach drafts**. At 390×844 the tab shows **Personal info**, then **Outreach drafts**. At 1280×800 a saved draft is one row with its subject, state and version: press the row to open it before you read the draft or press **Edit draft**. At 390×844 it is always open. Seed again for the second size, so that each run starts without drafts.

### Restrictions

1. As the operator, open Devon. The email is a `mailto:` link and the phone number a `tel:` link. There is no restriction.
2. Open Casey. The page says `Do not contact: this person asked not to be contacted.` The email and phone number are plain text, and the page has no `mailto:` or `tel:` link.
3. Open Avery, then Blake. Both show `office-<marker>@example.invalid` as plain text with `Unresolved shared address: a reply cannot be matched to one person.` At 1280×800 it also has the labels `Shared office` and `Read by several people`. At 390×844 it is under `Shared by the practice`. Neither page has a `mailto:` link.
4. Block requests to `/rest/v1/email_reply_matches` in the browser and reload Devon. After a few automatic retries, the page says that the contact restrictions could not be loaded and offers **Retry**. The email and phone number are plain text. Unblock the requests and press **Retry** with the keyboard: both links come back.
5. Sign out, then sign in with the agent account that the seed printed. Open Devon, Casey and Avery. Each page says `Agent sessions cannot contact people. A teammate has to do it.` and has no `mailto:` or `tel:` link.

### Drafts

6. Sign in as the operator and open Devon. **Outreach drafts** says `No outreach draft yet.` Press **Compose draft**, keep the email address, and write a subject and a message for Devon. Above **To**, **From** says `No inbox is connected.` and offers **Connect Google**, which opens `#/settings/google` in a new tab and leaves the text in place. **Review draft** shows the same **From** row, then the exact address, subject and message. Press **Save draft**.
7. Do the same for Emery with other text. Reload both records. Each shows `v1` (`Version 1` on the row at 1280×800) and `Pending approval`. The open draft has its own address, subject and message. **Why delivery is blocked** lists the pending approval and `Delivery is off`.
8. Compose and save a draft for Casey, then for Avery. The address step, the review step and the saved draft all name the restriction: the sentence from step 2 for Casey, and `Unresolved shared address: a reply cannot be matched to one person.` for Avery. Casey's **Compose draft** and **Call** beside each other, in the header at 1280×800 and above the tabs at 390×844, are unavailable, so press the one in **Outreach drafts**.
9. Approve Devon's draft as the separate approver with the script below, then reload Devon. The draft is `v1` and `Approved`, and delivery is still off.
10. Open the draft and press **Edit draft**, change the message and review it. The review says that the approval of v1 no longer applies. Press **Save as v2** and reload: the draft is `v2` and `Pending approval`, and still says that the approval of v1 no longer applies.
11. Sign in with the agent account and open Devon. The section says that agent sessions cannot approve or send drafts. Look at the page, the edit step and the review step: no button sends or approves a draft. No step as the operator had one either. **From** says `No inbox is connected.` without **Connect Google**.
12. Sign in as the approver and open Devon. Press **Compose draft**: **From** shows `approver-<marker>@example.invalid` above **To**. Write a subject and a message and press **Review draft**. The review step shows **From** with that address, then the recipient, subject and message. Press **Save draft**: a second draft is `v1` and `Pending approval`. No step has a button that sends or approves. A contact with only a phone number has no **From** row.

For step 9, take the id of the contact and the approver account from the seed output:

```sh
CONTACT_ID=<id> APPROVER_EMAIL=<email> APPROVER_PASSWORD=<password> node --env-file=.env.e2e --input-type=module <<'APPROVE'
import { createClient } from "@supabase/supabase-js";
const { VITE_SUPABASE_URL: url, VITE_SB_PUBLISHABLE_KEY: key, CONTACT_ID, APPROVER_EMAIL: email, APPROVER_PASSWORD: password } = process.env;
if (!["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw new Error("Local lane only");
const db = createClient(url, key, { auth: { persistSession: false } });
const run = async (query) => {
  const { data, error } = await query;
  if (error) throw error;
  return data;
};
await run(db.auth.signInWithPassword({ email, password }));
const { revision_id } = await run(
  db.from("crm_outreach_draft_recipients").select("revision_id").eq("contact_id", CONTACT_ID).order("id", { ascending: false }).limit(1).single(),
);
const state = await run(db.from("crm_outreach_approval_state").select().eq("current_revision_id", revision_id).single());
const decision = await run(
  db.rpc("decide_outreach_draft", {
    p_draft_id: state.draft_id,
    p_revision_id: revision_id,
    p_content_hash: state.current_content_hash,
    p_decision: "approved",
  }),
);
console.log({ draft_id: decision.draft_id, revision_id: decision.revision_id, decision: decision.decision });
APPROVE
```

After steps 7, 10 and 12, read the saved state independently. `attempts` must be 0. `sender_account_id` is null on every revision that the operator saved, and the approver's `account_id` on the revision of step 12:

```sh
node --env-file=.env.e2e --input-type=module <<'READ'
import { createClient } from "@supabase/supabase-js";
const { VITE_SUPABASE_URL: url, SERVICE_ROLE_KEY: key } = process.env;
if (!["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw new Error("Local lane only");
const db = createClient(url, key, { auth: { persistSession: false } });
const run = async (query) => {
  const { data, error } = await query;
  if (error) throw error;
  return data;
};
console.log(await run(db.from("crm_outreach_draft_recipients").select("revision_id, contact_id, recipient_address, subject, body").order("id")));
console.log(await run(db.from("crm_outreach_draft_revisions").select("id, draft_id, revision_number, sender_account_id").order("id")));
console.log(await run(db.from("crm_outreach_approval_state").select("draft_id, current_revision_id, is_approved").order("draft_id")));
console.log({ attempts: (await run(db.from("crm_delivery_attempts").select("id"))).length });
READ
```

To count the links on a page, run `document.querySelectorAll('a[href^="mailto:"], a[href^="tel:"]').length` in the browser console. Do not activate a link.

## Teardown and evidence

Keep sanitized screenshots of Reach on desktop and Personal info on mobile for Devon, Casey and Avery as the operator, of the failed check, and of Devon as the agent. Also keep one of the review step as the operator and as the approver, of each saved draft, and of Devon's `v2`. Keep the link count for each page, the output of the independent read, the fixture marker and the tested commit. Discard the lane: a restricted contact cannot be deleted. The Playwright fixtures reset data, so run `e2e/compose-draft.spec.ts` in a separate test instance from the observation session. `--project=compose-draft --no-deps` runs that spec alone.
