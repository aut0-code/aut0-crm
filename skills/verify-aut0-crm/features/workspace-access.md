# Workspace access

## Source paths

- `src/components/atomic-crm/settings/AccessSettings.tsx`, `SettingsPage.tsx`, `SettingsPageMobile.tsx`
- `src/components/atomic-crm/providers/supabase/workspace-access.ts`
- `supabase/functions/users/index.ts`, `roster.ts`

## How to get to it

Setup: a fresh isolated lane from the skill's Launch section. `factory-setup.sh` and `factory-boot.sh` print the lane's `app_port` and `api_port`. Use them for `<app_port>` and `<api_port>` below: 5175 and 54341 on slot 0, 5176 and 54361 on slot 1. The mail catcher listens on `<mail_port>`, which is `<api_port>` plus 3. On a shifted lane slot, run `export VITE_SUPABASE_URL=http://127.0.0.1:<api_port>` first.

`supabase/functions/.env` sets `CRM_INVITE_DELIVERY=none`, so the lane accepts only `example.invalid` invitations and sends no mail. Check that line before inviting anyone. If it is missing, report BLOCKED.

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

Run the steps at 1280×800, then seed again and repeat them at 390×844, each time in a new browser context. Record browser requests from the start. `<settings>` is `http://127.0.0.1:<app_port>/#/settings`. On mobile, the **Access** section is below **Profile**.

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

10. List the recorded requests. The only host is 127.0.0.1.

## Teardown and evidence

Keep sanitized desktop and mobile screenshots of the admin roster, the invited member, the revoked member after reloading, and the ordinary member's read-only view, plus the desktop **Tasks** section after step 6. Capture the viewport only. Also keep the mail catcher output, the independent reads, the request list, the fixture marker and the tested commit. Delete `test-results/workspace-access-seed.json` and discard the lane.
