# Compose draft

This journey covers the contact restrictions that a draft must respect, as the record page shows them. No page composes a draft yet: the unit tests cover saving, revising and approval invalidation in `compose-draft.ts`.

## Source paths

- `src/components/atomic-crm/contacts/ContactShow.tsx`, `ContactAside.tsx`, `ContactPersonalInfo.tsx`, `ContactRestrictions.tsx`, `useContactOutreach.ts`
- `src/components/atomic-crm/providers/supabase/compose-draft.ts`
- `supabase/schemas/03_views.sql` (`contact_outreach_eligibility`, `email_reply_matches`)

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
await provider("Avery", harbor.id);
await provider("Blake", harbor.id);
const casey = await provider("Casey", northside.id, ...listed("casey", "+1 555 010 0199"));
await provider("Devon", eastgate.id, ...listed("devon", "+1 555 010 0142"));
await add("contact_channels", { company_id: harbor.id, kind: "email", value: `office-${marker}@example.invalid` });
await run(db.from("contact_restrictions").insert({ contact_id: casey.id, source: "manual", reason_code: "requested" }));

const agent = { email: `agent-${marker}@example.invalid`, password: `synthetic-${marker}` };
const id = crypto.randomUUID();
await run(db.from("user_invitations").insert({ user_id: id }));
const { error } = await db.auth.admin.createUser({
  id,
  ...agent,
  email_confirm: true,
  user_metadata: { first_name: "Synthetic", last_name: "Agent" },
  app_metadata: { actor_type: "agent", crm_role: "agent" },
});
if (error) throw error;
console.log({ marker, agent, contacts: await run(db.from("contacts").select("id, first_name").like("last_name", `%${marker}`)) });
SEED
```

Avery and Blake are two doctors who share the Harbor inbox. Casey asked not to be contacted and works in a separate practice, because a restriction also blocks the channels of the contact's practice. Devon is the reachable control. The empty `avatar` keeps the database from looking one up on a remote host.

Open each record at `http://127.0.0.1:<app_port>/#/contacts/<id>/show`, with the ids that the seed printed. Run every step at 1280×800, in **Personal info** beside the record, and at 390×844, in the **Details** tab.

1. As the operator, open Devon. The email is a `mailto:` link and the phone number a `tel:` link. There is no restriction.
2. Open Casey. The page says `Do not contact: this person asked not to be contacted.` The email and phone number are plain text, and the page has no `mailto:` or `tel:` link.
3. Open Avery, then Blake. Under `Shared by the practice`, both show `office-<marker>@example.invalid` as plain text with `Unresolved shared address: a reply cannot be matched to one person.` Neither page has a `mailto:` link.
4. Block requests to `/rest/v1/email_reply_matches` in the browser and reload Devon. After a few automatic retries, the page says that the contact restrictions could not be loaded and offers **Retry**. The email and phone number are plain text. Unblock the requests and press **Retry** with the keyboard: both links come back.
5. Sign out, then sign in with the agent account that the seed printed. Open Devon, Casey and Avery. Each page says `Agent sessions cannot contact people. A teammate has to do it.` and has no `mailto:` or `tel:` link.

To count the links on a page, run `document.querySelectorAll('a[href^="mailto:"], a[href^="tel:"]').length` in the browser console. Do not activate a link.

## Teardown and evidence

Keep sanitized desktop and mobile screenshots of Personal info for Devon, Casey and Avery as the operator, of the failed check, and of Devon as the agent. Keep the link count for each page, the fixture marker and the tested commit. Discard the lane: a restricted contact cannot be deleted.
