# Campaign settings

An administrator sets the postal address and the sending hours that every campaign uses. A teammate sees the same card and cannot change it. Nothing in this journey sends mail.

## Source paths

- `src/components/atomic-crm/settings/SendingSettings.tsx`, `SettingsCard.tsx`, `GoogleConnectionsPage.tsx`
- `src/components/atomic-crm/providers/supabase/campaign-sending.ts`
- `src/components/atomic-crm/providers/commons/messages/campaignSending.ts`
- `public.get_campaign_sending` and `public.save_campaign_sending` in `supabase/schemas/14_campaigns.sql`

## How to get to it

Setup: a fresh isolated lane from the skill's Launch section. `factory-setup.sh` and `factory-boot.sh` print the lane's `app_port`, `api_port` and `project_id`. Use them for `<app_port>`, `<api_port>` and `<project_id>` below: 5175, 54341 and `atomic-crm-e2e` on slot 0. On a shifted lane slot, run `export VITE_SUPABASE_URL=http://127.0.0.1:<api_port>` first.

Run the seed from the checkout before each screen size. It adds an administrator and an ordinary member:

```sh
mkdir -p test-results
node --env-file=.env.e2e --input-type=module > test-results/campaign-settings-seed.json <<'SEED'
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
const member = async (role, first_name, administrator) => {
  const id = crypto.randomUUID();
  const email = `${role}-${marker}@example.invalid`;
  await run(db.from("user_invitations").insert({ user_id: id }));
  await run(db.auth.admin.createUser({ id, email, password, email_confirm: true, user_metadata: { first_name, last_name: `Member-${marker}` } }));
  return run(db.from("sales").update({ administrator }).eq("user_id", id).select("id, email, administrator").single());
};
const admin = await member("admin", "Ada", true);
const ordinary = await member("ordinary", "Olive", false);
console.log(JSON.stringify({ marker, password, admin, ordinary }, null, 2));
SEED
```

The settings belong to the workspace and outlive a seed. Before each screen size, including the first, clear them on this disposable lane:

```sh
docker exec supabase_db_<project_id> psql -U postgres -v ON_ERROR_STOP=1 -c "delete from public.crm_campaign_sending_settings where fixture_run_id is null"
```

This is the independent read. The service-role key cannot read these columns, so it asks the database:

```sh
docker exec supabase_db_<project_id> psql -U postgres -v ON_ERROR_STOP=1 -c "select postal_address, sending_start_hour, sending_end_hour, weekdays_only from public.crm_campaign_sending_settings where fixture_run_id is null"
```

This sends a change straight to the server as the ordinary member, without the page. It fails if the server accepts it:

```sh
node --env-file=.env.e2e --input-type=module <<'DENIED'
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
const { VITE_SUPABASE_URL: url, VITE_SB_PUBLISHABLE_KEY: key } = process.env;
if (!["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw new Error("Local lane only");
const { ordinary, password } = JSON.parse(readFileSync("test-results/campaign-settings-seed.json", "utf8"));
const db = createClient(url, key, { auth: { persistSession: false } });
const signIn = await db.auth.signInWithPassword({ email: ordinary.email, password });
if (signIn.error) throw signIn.error;
const { error, status } = await db.rpc("save_campaign_sending", { p_settings: { sending_end_hour: 20 } });
if (!error) throw new Error("The server accepted the change");
console.log(status, error.hint);
DENIED
```

Run the steps at 1280×800, then clear the settings, seed again and repeat them at 390×844, each time in a new browser context. `<page>` is `http://127.0.0.1:<app_port>/#/settings/google`. On desktop, the **Campaign sending** card is to the right of the Google cards. On mobile, it is below the Google Drive card.

1. Sign in as the administrator and open `<page>`. **Campaign sending** reads `No inbox connected`, **Hours** `8:00 AM to 5:00 PM, weekdays`, **Unsubscribe line** `On` and **Postal address** `Not set`. It has **Edit** and no **Add inbox**.
2. Using only the keyboard, press **Edit**. Focus moves to **Postal address**. Enter `<marker> Harbor Way, Suite 2, Springfield`, then set **Start** to `9:00 AM` and **End** to `4:00 PM`. Focus stays visible at each step. Press **Save**: the form closes and focus is on **Edit**.
3. Reload. The card reads `9:00 AM to 4:00 PM, weekdays` and shows the address. The independent read shows one row with the address, `9`, `16` and `t`.
4. Press **Edit**, set **End** to `9:00 AM` and press **Save**. The form says `Choose an end after the start.` Press **Cancel**: the card still reads `9:00 AM to 4:00 PM, weekdays`.
5. Switch between the light and the dark theme, with the card closed and with the form open. All text stays readable, and nothing scrolls sideways.
6. Log out, sign in as the ordinary member and open `<page>`. The card shows the same hours and address, and has no **Edit**.
7. Run the direct request above. It prints `403 crm_campaign_sending_forbidden`. The independent read is the same as in step 3.
8. Block requests to `/rest/v1/rpc/get_campaign_sending` in the browser and reload. The card says `Campaign sending could not be loaded.` with **Retry**, and the Google cards still load. Unblock them and press **Retry**: the card comes back.

Optional, on slot 0 only, because simulated consent needs its ports. Run the `supabase/functions/.env` check in [workspace-access](workspace-access.md) first.

9. Sign in as the administrator, open `<page>`, press **Connect** on Gmail, then **Allow**. Without a reload, **Campaign sending** shows the administrator's address, `Your connected inbox. The default` and `0 of 40 today`. Press **Edit**, set **Daily limit** to `60` and press **Save**. The card reads `0 of 60 today`, also after a reload.

## Teardown and evidence

Keep sanitized desktop and mobile screenshots of the administrator's card before the change and after the reload, the form with focus visible, the ordinary member's card, and the card in the dark theme. Capture the viewport only. Also keep the independent reads, the output of the direct request, the fixture marker and the tested commit. Delete `test-results/campaign-settings-seed.json` and discard the lane.
