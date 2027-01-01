# Invite access

## Source paths

- `src/components/atomic-crm/login/**`
- `src/components/atomic-crm/root/CRM.tsx`
- `src/components/atomic-crm/root/offlineCache.ts`
- `src/components/atomic-crm/providers/supabase/authProvider.ts`
- `src/components/admin/user-menu.tsx`
- `src/components/atomic-crm/settings/SettingsPageMobile.tsx`
- `src/components/supabase/set-password-page.tsx`
- `public/auth-callback.html`
- `e2e/invite-access.spec.ts`
- `e2e/design-parity/invite.spec.ts`

## How to get to it

Setup: a fresh isolated lane from the skill's Launch section. Never use the app's user or invitation screens, the forgot-password form or the `users` function here, because they send mail. From the checkout, seed the synthetic people and record straight into the lane database. On a shifted lane slot, export `VITE_SUPABASE_URL` with that lane's API first.

```sh
mkdir -p test-results
node --env-file=.env.e2e --input-type=module > test-results/invite-access-seed.json <<'SEED'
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
const member = async (role, first_name, last_name) => {
  const id = crypto.randomUUID();
  const email = `${role}-${marker}@example.invalid`;
  await run(db.from("user_invitations").insert({ user_id: id }));
  await run(db.auth.admin.createUser({ id, email, password, email_confirm: true, user_metadata: { first_name, last_name } }));
  return run(db.from("sales").select("id, user_id, email, first_name, last_name").eq("user_id", id).single());
};
const invitedA = await member("invited-a", "Iris", "Invited");
const invitedB = await member("invited-b", "Bram", "Teammate");
const revoked = await member("revoked", "Remy", "Revoked");
await run(db.from("sales").update({ disabled: true }).eq("id", revoked.id));
await run(db.auth.admin.updateUserById(revoked.user_id, { ban_duration: "87600h" }));
const sales_id = invitedA.id;
const company = await run(db.from("companies").insert({ name: `Invite Access Clinic ${marker}`, sales_id }).select("id").single());
const now = new Date().toISOString();
const contact = await run(db.from("contacts").insert({ first_name: "Jordan", last_name: `Prospect-${marker}`, company_id: company.id, sales_id, first_seen: now, last_seen: now, tags: [], email_jsonb: [], phone_jsonb: [] }).select("id").single());
await run(db.from("contact_notes").insert({ contact_id: contact.id, sales_id, text: `Private invite-access note ${marker}`, status: "cold" }));
const unknown = { email: `unknown-${marker}@example.invalid` };
console.log(JSON.stringify({ marker, password, invitedA, invitedB, revoked, unknown, contactId: contact.id }, null, 2));
SEED
```

The file holds the marker, the contact id and the synthetic sign-ins. Unknown has no account. Private data means the contact `Jordan Prospect-<marker>`, its company, its note and the name `Iris Invited`. Record browser requests from the start. Run steps 1 to 7 at 1280×800, then seed again and repeat them at 390×844, each time in a new browser context. `<record>` is `http://127.0.0.1:5175/#/contacts/<contactId>/show`.

1. Signed out, open `<record>`. The app goes to `/#/login` and shows no private data.
2. Sign in as revoked, then as unknown on the same form. Each attempt shows one inline alert: `This account can't sign in. Check your email and password, or ask an administrator for an invitation.` There is no toast and no server error text, and the form stays enabled.
3. On the same form, sign in as invited A, using only the keyboard. Focus stays visible, and the app opens `<record>` with the contact name and note. Open `/#/`, then `<record>` again: the record still opens.
4. Log out, from the user menu on desktop and from `/#/settings` on mobile. Reload, open `<record>` again, then press the browser's Back button. Every screen is the login form with no private data.
5. In the same browser, open `/#/login` and sign in as invited B. The user menu on desktop, or the **Profile** section of `/#/settings` on mobile, shows `Bram Teammate` and not `Iris Invited`. On mobile, the **Access** section below it lists every member, `Iris Invited` included. Log out.
6. Sign in as invited A and open `<record>` again. Expire the session in the browser console, then reload. The app goes to `/#/login` with no private data.

   ```js
   const key = Object.keys(localStorage).find((name) => /^sb-.*-auth-token$/.test(name));
   const session = JSON.parse(localStorage.getItem(key));
   localStorage.setItem(key, JSON.stringify({ ...session, expires_at: 1, refresh_token: "expired-synthetic-token" }));
   ```

7. Sign in as invited A and open `<record>`. Revoke that account with the command below, which prints an independent read of the saved state: `disabled` is `true` and `banned_until` is in the future. Reload. The app goes to `/#/login?reason=access_removed` with no private data. One inline alert says `Your access to this CRM has been removed.` There is no toast. Sign in as invited A again: the inline alert from step 2 replaces it.

   ```sh
   node --env-file=.env.e2e --input-type=module <<'REVOKE'
   import { readFileSync } from "node:fs";
   import { createClient } from "@supabase/supabase-js";
   const { VITE_SUPABASE_URL: url, SERVICE_ROLE_KEY: key } = process.env;
   if (!["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw new Error("Local lane only");
   const db = createClient(url, key, { auth: { persistSession: false } });
   const { user_id } = JSON.parse(readFileSync("test-results/invite-access-seed.json", "utf8")).invitedA;
   const update = await db.from("sales").update({ disabled: true }).eq("user_id", user_id);
   const ban = await db.auth.admin.updateUserById(user_id, { ban_duration: "87600h" });
   if (update.error || ban.error) throw update.error ?? ban.error;
   const { data: sale } = await db.from("sales").select("disabled").eq("user_id", user_id).single();
   const { data: account } = await db.auth.admin.getUserById(user_id);
   console.log({ disabled: sale.disabled, banned_until: account.user.banned_until });
   REVOKE
   ```

8. At 390×844, seed again and repeat steps 6 and 7 with the network throttled to Slow 3G just before each reload. Watch the screen until the login form appears: the record must not show in between. Then run this in the browser console, which must print `false`:

   ```js
   (localStorage.getItem("REACT_QUERY_OFFLINE_CACHE") ?? "").includes("Prospect-");
   ```

9. In a new browser context at 1280×800, join from an invitation. This command creates an invited person and the link of their invitation, without sending mail:

   ```sh
   node --env-file=.env.e2e --input-type=module > test-results/invite-access-link.json <<'INVITE'
   import { createClient } from "@supabase/supabase-js";
   const { VITE_SUPABASE_URL: url, SERVICE_ROLE_KEY: key } = process.env;
   if (!["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw new Error("Local lane only");
   const db = createClient(url, key, { auth: { persistSession: false } });
   const run = async (query) => {
     const { data, error } = await query;
     if (error) throw error;
     return data;
   };
   const id = crypto.randomUUID();
   const email = `invitee-${id.slice(0, 8)}@example.invalid`;
   const appPort = 5175 + (new URL(url).port - 54341) / 20;
   await run(db.from("user_invitations").insert({ user_id: id }));
   await run(db.auth.admin.createUser({ id, email, user_metadata: { first_name: "Nia", last_name: "Newcomer" } }));
   const { properties } = await run(db.auth.admin.generateLink({ type: "invite", email, options: { redirectTo: `http://localhost:${appPort}/auth-callback.html` } }));
   console.log(JSON.stringify({ email, link: properties.action_link }, null, 2));
   INVITE
   ```

   Open `link` in the browser. Opening it uses it up, so do not fetch it first. The page says `Join aut0 CRM` with `Nia Newcomer` and the address from the file, and the address bar ends in `/#/set-password` with no token. Type a password of your choice in both fields and press `Save password and continue`: Today opens. Open `link` again: the page says `This link no longer works`, and `Go to sign in` leads away from it. Do not press a Google button.

10. List the recorded requests. The only hosts are 127.0.0.1 and, in step 9, localhost. None goes to `/auth/v1/invite` or `/auth/v1/recover`. Requests to `/functions/v1/users` are only `GET` (or its `OPTIONS` preflight), from the roster on the mobile settings.

## Teardown and evidence

Keep sanitized desktop and mobile screenshots of the denied alert, the opened record, the signed-out screen, the second identity and the screen after revocation. Also keep the revocation read, the request list, the fixture marker and the tested commit. Delete `test-results/invite-access-seed.json` and `test-results/invite-access-link.json`, and discard the lane. The Playwright fixtures reset data, so run `e2e/invite-access.spec.ts` in a separate test instance from the observation session.
