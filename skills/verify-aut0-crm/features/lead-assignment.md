# Lead assignment

## Source paths

- `src/components/atomic-crm/contacts/useAssignContacts.ts`, `useBulkAssign.ts`, `AssignMenuItems.tsx`, `BulkAssignButton.tsx`, `ContactAccountManager.tsx`
- `src/components/atomic-crm/contacts/ContactSelectionBar.tsx`, `ContactDetailsCard.tsx`, `ContactShowMobile.tsx`, `ContactListFilter.tsx`, `ContactInputs.tsx`
- `src/components/atomic-crm/sales/ownerFilters.ts`, `useOtherAccountManagers.ts`
- `src/components/atomic-crm/contacts/BulkAssignButton.test.tsx`, `ContactAccountManager.test.tsx`

## How to get to it

Setup: a fresh isolated lane from the skill's Launch section. `factory-setup.sh` and `factory-boot.sh` print the lane's `app_port` and `api_port`. Use them for `<app_port>` and `<api_port>` below: 5175 and 54341 on slot 0, 5176 and 54361 on slot 1. Open `http://127.0.0.1:<app_port>/` and sign up the first operator with a unique synthetic address at example.invalid. That operator is an administrator. An ordinary member sees only Me and Nobody in the assignment menus. Then seed one teammate and five contacts without an owner from the checkout. No mail is sent. On a shifted lane slot, run `export VITE_SUPABASE_URL=http://127.0.0.1:<api_port>` first.

```sh
mkdir -p test-results
node --env-file=.env.e2e --input-type=module > test-results/lead-assignment-seed.json <<'SEED'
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
const id = crypto.randomUUID();
await run(db.from("user_invitations").insert({ user_id: id }));
await run(db.auth.admin.createUser({ id, email: `teammate-${marker}@example.invalid`, password: "synthetic-password", email_confirm: true, user_metadata: { first_name: "Terry", last_name: `Mate-${marker}` } }));
const now = new Date().toISOString();
const leads = ["One", "Two", "Three", "Four", "Five"].map((first_name) => ({ first_name, last_name: `Lead-${marker}`, title: "Dermatology", sales_id: null, first_seen: now, last_seen: now, tags: [], email_jsonb: [], phone_jsonb: [], status: "cold" }));
const contacts = await run(db.from("contacts").insert(leads).select("id, first_name, sales_id"));
console.log(JSON.stringify({ marker, contacts }, null, 2));
SEED
cat test-results/lead-assignment-seed.json
```

Every seeded contact prints `"sales_id": null`. This independent read prints the owner, tags and status of each one:

```sh
node --env-file=.env.e2e --input-type=module <<'READ'
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
const { VITE_SUPABASE_URL: url, SERVICE_ROLE_KEY: key } = process.env;
if (!["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw new Error("Local lane only");
const db = createClient(url, key, { auth: { persistSession: false } });
const { marker } = JSON.parse(readFileSync("test-results/lead-assignment-seed.json", "utf8"));
const read = async (query) => {
  const { data, error } = await query;
  if (error) throw error;
  return data;
};
const sales = await read(db.from("sales").select("id, first_name, last_name"));
const contacts = await read(db.from("contacts").select("first_name, sales_id, tags, status").like("last_name", `%${marker}`).order("id"));
const nameOf = (id) => sales.filter((sale) => sale.id === id).map((sale) => `${sale.first_name} ${sale.last_name}`)[0] ?? "Nobody";
for (const { sales_id, ...contact } of contacts) console.log({ ...contact, owner: nameOf(sales_id) });
READ
```

1. At 1280×800, open `http://127.0.0.1:<app_port>/#/contacts` and open the contact One. In the **Details** card, **Account manager** reads `Nobody`, followed by **Assign to me**.
2. Press **Assign to me**. The row shows your name and **Assign to me** is gone. Reload: the row still shows your name.
3. Open Contacts and press **Me** under **Account manager** in the side menu. One is in the list. Reload: it is still there.
4. Press **Unassigned** under **Account manager**. **Me** is no longer pressed, and the list shows Two, Three, Four and Five, not One.
5. Select Two, Three and Four. In the bar at the bottom, press **Assign**, which sits between **Add tag** and **Export**. The menu lists **Me**, then `Terry Mate-<marker>` with any other active member, then **Nobody**. Choose Terry.
6. `Account manager updated for 3 contacts` appears, the bar goes away, and only Five is left. Reload: only Five is listed.
7. Open Two, Three and Four. Each one shows Terry as **Account manager**. Run the independent read: One is yours, those three are Terry's, Five has Nobody, and every contact keeps its `cold` status and empty tags.
8. On Two, press the account manager's name. Choose **Nobody** in the menu. The row reads `Nobody` after a reload.
9. Open Three's edit form, choose **Nobody** under **Account manager**, and save. The record reads `Nobody` after a reload. The **New contact** form starts with your name and does not offer **Nobody**, because the database gives a new contact without an owner to its creator.
10. At 390×844, open Five and its **Details** tab. Under **Account manager**, press **Assign to me**: your name shows after a reload. In Contacts, open the filter sheet, press **Unassigned** and **Confirm**. Two and Three are listed, and an **Unassigned** button above the list removes the filter. Selecting many contacts is only available on desktop.
11. Repeat steps 5 and 8 with the keyboard only, in light and dark theme. The focus is always visible, and nothing scrolls sideways at either width.

A failed update cannot be forced from the page. `BulkAssignButton.test.tsx` covers the message with both counts and **Try again**.
