# Workspace access

## Source paths

- `src/components/atomic-crm/settings/AccessSettings.tsx`, `GoogleConnections.tsx`, `GoogleConnectionsPage.tsx`, `GoogleConnectionCard.tsx`, `googleServices.ts`, `SettingsPage.tsx`, `SettingsPageMobile.tsx`
- `src/components/atomic-crm/login/googleConsentReturn.ts`
- `src/components/atomic-crm/providers/supabase/workspace-access.ts`
- `supabase/functions/users/index.ts`, `roster.ts`
- `supabase/functions/google-connect/index.ts`, `testProvider.ts`, `supabase/functions/_shared/googleConsent.ts`
- `supabase/migrations/20261228070100_crm_google_cursors.sql`
- `e2e/workspace-access.spec.ts`

## How to get to it

Setup: a fresh isolated lane from the skill's Launch section. `factory-setup.sh` and `factory-boot.sh` print the lane's `app_port` and `api_port`. Use them for `<app_port>` and `<api_port>` below: 5175 and 54341 on slot 0, 5176 and 54361 on slot 1. The mail catcher listens on `<mail_port>`, which is `<api_port>` plus 3. On a shifted lane slot, run `export VITE_SUPABASE_URL=http://127.0.0.1:<api_port>` first.

`supabase/functions/.env` sets `CRM_INVITE_DELIVERY=none`, so the lane accepts only `example.invalid` invitations and sends no mail. Check that line before inviting anyone. If it is missing, report BLOCKED.

The Google steps use simulated consent and need slot 0, because the committed redirect and consent addresses name ports 5175 and 54341. This must print `5`. If it does not, or the lane has another slot, report the Google steps BLOCKED.

```sh
grep -cE '^(GOOGLE_CONNECT_MODE=test|GOOGLE_DESIGNATED_ACCOUNTS=sales@example\.invalid,events@example\.invalid|GOOGLE_ALLOWED_DOMAINS=example\.invalid|GOOGLE_ALLOWED_REDIRECT_URIS=http://127\.0\.0\.1:5175/,.*|GOOGLE_OAUTH_AUTH_URL=http://127\.0\.0\.1:54341/.*)$' supabase/functions/.env
```

Run the seed from the checkout before each screen size. It adds an admin, an approver and an ordinary member, and replaces the lane's saved configuration with one whose task types include a custom `Site visit`.

```sh
mkdir -p test-results
node --env-file=.env.e2e --input-type=module > test-results/workspace-access-seed.json <<'SEED'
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
const member = async (role, first_name, administrator, app_metadata = {}) => {
  const id = crypto.randomUUID();
  const email = `${role}-${marker}@example.invalid`;
  const last_name = `Member-${marker}`;
  await run(db.from("user_invitations").insert({ user_id: id }));
  await run(db.auth.admin.createUser({ id, email, password, email_confirm: true, user_metadata: { first_name, last_name }, app_metadata }));
  return run(db.from("sales").update({ administrator }).eq("user_id", id).select("id, email, first_name, last_name, administrator").single());
};
const admin = await member("admin", "Ada", true);
const approver = await member("approver", "Avery", false, { crm_role: "approver" });
const ordinary = await member("ordinary", "Olive", false);
await run(db.from("configuration").upsert({ id: 1, config: { taskTypes: [{ value: "none", label: "None" }, { value: "call", label: "Call" }, { value: "site-visit", label: "Site visit" }] } }));
console.log(JSON.stringify({ marker, password, admin, approver, ordinary, invitee: `invitee-${marker}@example.invalid` }, null, 2));
SEED
```

The file holds the marker and the synthetic sign-ins. This independent read prints the seeded and invited accounts, and the saved configuration:

```sh
node --env-file=.env.e2e --input-type=module <<'READ'
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
const { VITE_SUPABASE_URL: url, SERVICE_ROLE_KEY: key } = process.env;
if (!["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw new Error("Local lane only");
const db = createClient(url, key, { auth: { persistSession: false } });
const { marker } = JSON.parse(readFileSync("test-results/workspace-access-seed.json", "utf8"));
const sales = await db.from("sales").select("user_id, email, first_name, last_name, administrator, disabled").like("email", `%-${marker}@example.invalid`).order("id");
if (sales.error) throw sales.error;
for (const { user_id, ...sale } of sales.data) {
  const { data, error } = await db.auth.admin.getUserById(user_id);
  if (error) throw error;
  console.log({ ...sale, crm_role: data.user.app_metadata.crm_role, banned_until: data.user.banned_until });
}
const configuration = await db.from("configuration").select("config").eq("id", 1).single();
if (configuration.error) throw configuration.error;
const { companySectors, taskTypes } = configuration.data.config;
console.log(JSON.stringify({ companySectors, taskTypes }));
READ
```

This independent `google-connect` read signs in as the seeded ordinary member and prints each account without its id. It fails if the reply names a credential:

```sh
node --env-file=.env.e2e --input-type=module <<'GOOGLE'
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
const { VITE_SUPABASE_URL: url, VITE_SB_PUBLISHABLE_KEY: key } = process.env;
if (!["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw new Error("Local lane only");
const { ordinary, password } = JSON.parse(readFileSync("test-results/workspace-access-seed.json", "utf8"));
const db = createClient(url, key, { auth: { persistSession: false } });
const signIn = await db.auth.signInWithPassword({ email: ordinary.email, password });
if (signIn.error) throw signIn.error;
const { data, error } = await db.functions.invoke("google-connect", { method: "GET" });
if (error) throw error;
if (/credential|token|SYNTH-TEST/i.test(JSON.stringify(data).replaceAll("credential_missing", ""))) throw new Error("The reply names a credential");
for (const { accountEmail, status, scopes, isDesignated, isOwn } of data.data.connections) console.log({ accountEmail, status, scopes, isDesignated, isOwn });
GOOGLE
```

This sends changes straight to the server as the seeded ordinary member, without the page. It fails if any is accepted:

```sh
node --env-file=.env.e2e --input-type=module <<'DENIED'
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
const { VITE_SUPABASE_URL: url, VITE_SB_PUBLISHABLE_KEY: key } = process.env;
if (!["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw new Error("Local lane only");
const { marker, ordinary, approver, password } = JSON.parse(readFileSync("test-results/workspace-access-seed.json", "utf8"));
const db = createClient(url, key, { auth: { persistSession: false } });
const signIn = await db.auth.signInWithPassword({ email: ordinary.email, password });
if (signIn.error) throw signIn.error;
const invitation = { email: `denied-${marker}@example.invalid`, first_name: "Denied", last_name: "Invitee", disabled: false, administrator: false };
const start = { action: "start", accountEmail: "events@example.invalid", redirectUri: "http://127.0.0.1:5175/" };
for (const [change, name, method, body] of [
  ["invite", "users", "POST", invitation],
  ["revoke Avery", "users", "PATCH", { sales_id: approver.id, disabled: true }],
  ["connect", "google-connect", "POST", start],
  ["disconnect", "google-connect", "POST", { action: "disconnect", accountEmail: "sales@example.invalid" }],
]) {
  const { error } = await db.functions.invoke(name, { method, body });
  if (!error?.context?.status) throw error ?? new Error(`The server accepted: ${change}`);
  const { code, message } = await error.context.json();
  console.log(`${change}: ${error.context.status} ${code ?? message}`);
}
DENIED
```

Connections outlive a seed, and so does the account registry, which keeps the person who last connected each account. A new seed's approver who connects an account that an earlier approver left connected sees `The Google connection was not completed. Try again.` Before each screen size, including the first, clear both on this disposable lane so that both accounts start as not connected. A campaign person can point at a registry row, which then cannot be deleted, so the clear first takes the accounts off campaign people:

```sh
docker exec -i supabase_db_atomic-crm-e2e psql -U postgres -v ON_ERROR_STOP=1 --single-transaction <<'CLEAR'
update public.crm_campaign_people set assigned_account_id = null where assigned_account_id is not null;
delete from public.crm_google_accounts;
delete from vault.secrets where name like 'crm\_google\_%';
CLEAR
```

Run the steps at 1280×800, then clear the connections, seed again and repeat them at 390×844, each time in a new browser context. Record browser requests from the start. `<settings>` is `http://127.0.0.1:<app_port>/#/settings`. On mobile, the **Access** section is below **Profile**, and **Google connections** is below **Access**.

1. Sign in as the admin and open `<settings>`. **Access** lists Ada, Avery and Olive. Ada reads `Admin` and `Active`, and has no **Revoke** button. Avery reads `Approver`. Avery and Olive read `Invited`, because they have never signed in.
2. Under **Invite a member**, using only the keyboard, enter the first name `Nora`, the last name `Newcomer` and the seed's `invitee` address, leave **Admin** off, and press **Invite**. Focus stays visible. Nora appears as `Invited` and the fields are empty again. Reload: Nora is still `Invited`.
3. Invite `Nora Newcomer` at the same address again. An inline alert says the address is already used by another user. Then change the address to one at `example.com`: the alert says that only `example.invalid` addresses can be invited. No member is added either time.
4. Check the mail catcher. `total` is `0`:

   ```sh
   curl -fsS http://127.0.0.1:<mail_port>/api/v1/messages
   ```

5. Press **Revoke** on Nora's row. Nora reads `Revoked`, with the same name and address and no **Revoke** button. Reload: Nora is still `Revoked`. In the independent read, Nora has `disabled: true` and a `banned_until` in the future, and the seeded accounts are unchanged.
6. On desktop only, because the mobile settings have no configuration form: under **Companies**, rename the first sector to `Synthetic sector <marker>`, press **Save** and reload. The new sector is there, and **Tasks** still lists `Site visit`. The independent read shows both.
7. Log out, from the user menu on desktop and from `<settings>` on mobile. Sign in as the ordinary member and open `<settings>` by its address, because the desktop menu links to it only for admins. The page stays on `/#/settings`. **Access** lists the same people, with `Approver` on Avery and `Active` on Olive. There is no **Invite a member**, no **Revoke**, and no configuration form or **Save** button.
8. Block requests to `/functions/v1/users` in the browser and reload. **Access** says `Workspace members could not be loaded.` with **Retry**. Unblock them and press **Retry**: the roster comes back.
9. On mobile only, wait two seconds, then run this in the browser console. It must print `false`, because the roster is never saved for offline use:

   ```js
   (localStorage.getItem("REACT_QUERY_OFFLINE_CACHE") ?? "").includes("approver-");
   ```

10. Log out and sign in as the approver, then open `<settings>`. **Google connections** lists `sales@example.invalid` and `events@example.invalid`. Both read `Not connected`, and `Not synced yet` for Gmail and for Calendar. Each has a **Connect** button.
11. Using only the keyboard, press **Connect** on `sales@example.invalid`. Focus stays visible. The **Simulated Google consent** page names `sales@example.invalid`, lists `Read email` and `Read calendar`, and has **Allow** and **Cancel**. Press **Cancel**: the browser returns to `/#/settings`, **Google connections** says `Google access was not granted. Nothing was connected.`, both accounts still read `Not connected`, the address holds no `error` or `state`, and the approver is still signed in. Press **Connect** on `sales@example.invalid` again, then **Allow**. The simulated consent returns to the app root, which opens `/#/settings`, and the message is gone. That account reads `Connected`, `Gmail read-only` and `Calendar read-only`, with its Gmail and Calendar sync state, **Reconnect** and **Disconnect**. `events@example.invalid` is unchanged. The address no longer holds `code` or `state`, and the page shows no token, credential or scope address. Reload: the account is still `Connected` and no error appears. The `google-connect` read shows `connected` with the two read-only scopes.
12. Log out, sign in as the ordinary member and open `<settings>`. **Google connections** shows the same accounts and states, with no **Connect**, **Reconnect** or **Disconnect** button.
13. Run the independent reads, then the direct requests above, then the reads again. The direct requests print `401 Not Authorized` for the invitation and for revoking Avery, and `403 approval_forbidden` for connecting and for disconnecting. Both reads are the same as before: there is no `denied-` account, Avery is not disabled, `sales@example.invalid` is still `connected` and `events@example.invalid` is still `not_connected`.
14. Sign in as the approver again and press **Disconnect** on `sales@example.invalid`. It reads `Disconnected`, has **Reconnect** and no **Disconnect**. Reload: it is still `Disconnected` with **Reconnect**. The `google-connect` read shows `disconnected` with no scopes.
15. Block requests to `/functions/v1/google-connect` in the browser and reload. **Google connections** says `Google connections could not be loaded.` with **Retry**, and **Access** still lists the members. Unblock them and press **Retry**: the accounts come back.
16. On mobile only, wait two seconds, then run this in the browser console. It must print `false`:

    ```js
    (localStorage.getItem("REACT_QUERY_OFFLINE_CACHE") ?? "").includes(
      "sales@example.invalid",
    );
    ```

17. Log out and sign in as the ordinary member. Open **Google connections** from the person menu on desktop, and from the More page on mobile. The address is `/#/settings/google`. The page says `Choose what the CRM can use from your Google account.` and has a Gmail, a Google Calendar and a Google Drive card. Each reads `Not connected` and has **Connect**. There is no Google Meet card, and nothing scrolls sideways.
18. Using only the keyboard, press **Connect** on Gmail. Focus stays visible. The **Simulated Google consent** page names the member's own address and lists only `Read email` and `Send email`. Press **Cancel**: the browser returns to `/#/settings/google`, which says `Google access was not granted. Nothing was connected.` All three cards still read `Not connected`, the address holds no `error` or `state`, and the member is still signed in.
19. Press **Connect** on Gmail again, then **Allow**. The browser returns to `/#/settings/google`, and the message is gone. Gmail reads `Connected`, shows the member's address and has **Disconnect**. Google Calendar and Google Drive still read `Not connected`. The address holds no `code` or `state`. Reload: Gmail is still `Connected`. The `google-connect` read shows the member's address with `isOwn: true`, `connected` and the two Gmail scopes.
20. Press **Connect** on Google Calendar, then **Allow**. Gmail and Google Calendar both read `Connected`. Press **Disconnect** on Gmail. A dialog names the account and says that Gmail, Google Calendar and Google Drive all stop working. Press **Cancel**: nothing changes. Press **Disconnect** again and confirm: all three cards read `Not connected`, also after a reload.
21. Block requests to `/functions/v1/google-connect` in the browser and reload. The page says `Google connections could not be loaded.` with **Retry**. Unblock them and press **Retry**: the three cards come back. Switch to the dark theme: every text and icon stays readable.
22. List the recorded requests. The only host is 127.0.0.1, and no path starts with `/functions/v1/google-delivery`.

## Teardown and evidence

Keep sanitized desktop and mobile screenshots of the admin roster, the invited member, the revoked member after reloading, the ordinary member's read-only view, the connected and the disconnected Google account after reloading, the ordinary member's Google connections in settings, and their own Google connections page after the cancel and after connecting, plus the desktop **Tasks** section after step 6. Capture the viewport only. Also keep the mail catcher output, the independent reads, including `google-connect`, the direct-request output from step 13, the request list with `code` and `state` values removed, the fixture marker and the tested commit. Delete `test-results/workspace-access-seed.json` and discard the lane.

`e2e/workspace-access.spec.ts` is the automated regression for this journey. It deletes the lane's accounts, configuration and Google connections before each test, so run it on another lane, never on the one you are observing.
