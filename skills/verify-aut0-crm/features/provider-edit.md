# Provider edit

## Source paths

- `src/components/atomic-crm/contacts/ContactCreate.tsx`, `ContactCreateSheet.tsx`, `ContactEdit.tsx`, `ContactEditSheet.tsx`, `ContactInputs.tsx`
- `src/components/atomic-crm/contacts/ProviderChannelInputs.tsx`, `ContactLoadStatus.tsx`, `ContactPersonalInfo.tsx`, `ChannelScopeBadge.tsx`, `useProviderForm.ts`
- `src/components/atomic-crm/providers/supabase/provider-edit.ts`
- `supabase/schemas/09_provider_edit.sql`
- `e2e/provider-edit.spec.ts`

## How to get to it

Setup: a fresh isolated lane from the skill's Launch section. `factory-setup.sh` and `factory-boot.sh` print the lane's `app_port` and `api_port`. Use them for `<app_port>` and `<api_port>` below: 5175 and 54341 on slot 0, 5176 and 54361 on slot 1. Open `http://127.0.0.1:<app_port>/` and sign up a synthetic operator with a unique address at example.invalid. The journey needs no seed: it creates its own provider and practice.

Run every step at 1280×800, then again at 390×844. Pick a fresh 8-character `<marker>` for each size. On mobile, the record's Personal info is in the **Details** tab, which has to be opened again after each save.

1. Open the create form. At 1280×800, go to `http://127.0.0.1:<app_port>/#/contacts/create`. At 390×844, press **Create** in the bottom bar, then **Contact**. The form says `No email or phone number yet. You can save without one.`
2. Enter first name `Avery` and last name `Provider-<marker>`. In **Company**, type `Harbor <marker>` and choose **Create Harbor <marker>**. Press **Save**. The record opens at `/#/contacts/<id>/show`. It has the badge `No channel`, and Personal info says `Not contactable` and `No email or phone number on file.` Note the id.
3. Open the edit form with **Edit contact**, or with the pencil button on mobile. Press **Add email or phone**, choose **Shared office** and **Email**, enter `office-<marker>@example.invalid` and press **Save**. The badge says `Shared`. Personal info says `Contactable` and lists the address with the label `Shared office`. The address is plain text, because a reply to it cannot be matched to one person.
4. Without reloading, open the edit form again. It lists the shared address as saved. Press **Add email or phone**, choose **Direct** and **Phone**, enter `+1 555 010 0177` and press **Save**. The badge says `Direct`, and the number has the label `Direct`.
5. Reload the page. The id in the address is the one from step 2, the two channels keep their labels, and Personal info still says `Contactable`.
6. Press **Search** in the header and type `Provider-<marker>`. Under Contacts there is one result.
7. Read the rows back from the checkout. On a shifted lane slot, run `export VITE_SUPABASE_URL=http://127.0.0.1:<api_port>` first.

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
   const contacts = await run(db.from("contacts").select("id, company_id").eq("last_name", `Provider-${MARKER}`));
   const [{ id, company_id }] = contacts;
   const channels = await run(
     db.from("contact_channels").select("contact_id, company_id, kind, value").or(`contact_id.eq.${id},company_id.eq.${company_id}`).order("id"),
   );
   console.log(contacts, channels);
   READ
   ```

   There is one contact. The email row has the practice's `company_id` and no `contact_id`. The phone row has the provider's `contact_id` and no `company_id`.
8. Block requests to `/rest/v1/contact_outreach_eligibility` in the browser and open the edit form. It says `Error loading contact` with **Retry**, has no **Save** button and does not go back to the list. Unblock the requests and press **Retry** with the keyboard: the form lists both channels.
9. Block the requests again and reload the record. After a few automatic retries, Personal info says that the contact restrictions could not be loaded and offers **Retry**. Unblock them and press **Retry**: `Contactable` is back.

Do not activate the phone link.

## Teardown and evidence

Keep sanitized desktop and mobile screenshots of the record after steps 2, 3 and 5, of the form in step 4 and of the failed form in step 8. Keep the output of step 7, the fixture markers and the tested commit. Discard the lane. The Playwright fixtures reset data, so run `e2e/provider-edit.spec.ts` in a separate test instance from the observation session. `--project=provider-edit --no-deps` runs that spec alone.
