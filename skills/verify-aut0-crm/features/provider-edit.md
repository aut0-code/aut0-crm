# Provider edit

## Source paths

- `src/components/atomic-crm/contacts/ContactCreate.tsx`, `ContactCreateSheet.tsx`, `ContactEdit.tsx`, `ContactEditSheet.tsx`, `ContactInputs.tsx`
- `src/components/atomic-crm/contacts/ProviderChannelInputs.tsx`, `ContactTagsInput.tsx`, `ProviderConflictAlert.tsx`, `ContactLoadStatus.tsx`, `ContactPersonalInfo.tsx`, `ChannelScopeBadge.tsx`, `useProviderForm.ts`
- `src/components/atomic-crm/providers/supabase/provider-edit.ts`
- `supabase/schemas/09_provider_edit.sql`
- `e2e/provider-edit.spec.ts`

## How to get to it

Setup: a fresh isolated lane from the skill's Launch section. `factory-setup.sh` and `factory-boot.sh` print the lane's `app_port` and `api_port`. Use them for `<app_port>` and `<api_port>` below: 5175 and 54341 on slot 0, 5176 and 54361 on slot 1. Open `http://127.0.0.1:<app_port>/` and sign up a synthetic operator with a unique address at example.invalid. The journey needs no seed: it creates its own provider and practice.

Run every step at 1280×800, then again at 390×844. Pick a fresh 8-character `<marker>` for each size. On desktop, the record lists its channels under **Reach**, without a `Contactable` or `Not contactable` line for this provider. On mobile, they are under Personal info in the **Details** tab, which has to be opened again after each save and after step 6.

1. Open the create form. At 1280×800, go to `http://127.0.0.1:<app_port>/#/contacts/create`. At 390×844, press **Create** in the bottom bar, then **Contact**. The form says `No email or phone number yet. You can save without one.`
2. Enter first name `Avery` and last name `Provider-<marker>`. In **Practice**, type `Harbor <marker>` and choose **Create Harbor <marker>**. Press **Save contact**, or **Save** on mobile. Every later **Save** means the same button. The record opens at `/#/contacts/<id>/show`. It has the badge `No channel`, and it says `No email or phone number on file.` On mobile, Personal info also says `Not contactable`. Note the id.
3. Open the edit form with **More contact actions**, then **Edit contact**. Press **Add email**, set **Type** to **Shared office**, enter `office-<marker>@example.invalid` and press **Save**. On mobile, the badge says `Shared office`. The record lists the address with the label `Shared office`. On mobile, Personal info says `Contactable`. The address is plain text, because a reply to it cannot be matched to one person.
4. Without reloading, open the edit form again. It lists the shared address as saved. Press **Add phone**, leave **Type** on **Direct**, enter `+1 555 010 0177` and press **Save**. The badge says `Direct`, and the number has the label `Direct`.
5. Reload the page. The id in the address is the one from step 2, and the two channels keep their labels. On mobile, Personal info still says `Contactable`.
6. At 390×844, press **Back to contacts** first, because the phone record has no **Search**. Press **Search** in the header and type `Provider-<marker>`. Under Contacts there is one result. Open it: the id in the address is the one from step 2.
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
9. Block the requests again and reload the record. After a few automatic retries, Reach (Personal info on mobile) says that the contact restrictions could not be loaded and offers **Retry**. Unblock them and press **Retry**: the message is gone, and the labels of the two channels are back.
10. Open the edit form and press **Add email**. Leave **Type** on **Direct**, enter `not-an-email` and press **Save**. The row says `Enter a valid email address.` and keeps the typed value. Press **Remove email**, then **Add phone**, and enter `555`: the row says `Enter a phone number of 7 to 20 digits.` Close the toast and press **Save**: the form stays open with `555`. Run the read of step 7 again: the channel rows are the same as before. Enter `+1 555 010 0188` and press **Save**. The record lists the number.
11. Give the provider a source, an identifier, a research snapshot and a restriction, and keep the output. The script only adds them the first time, so the same command is the read of step 14.

    ```sh
    MARKER=<marker> node --env-file=.env.e2e --input-type=module <<'PROTECTED'
    import { createClient } from "@supabase/supabase-js";
    const { VITE_SUPABASE_URL: url, SERVICE_ROLE_KEY: key, MARKER } = process.env;
    if (!["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw new Error("Local lane only");
    const db = createClient(url, key, { auth: { persistSession: false } });
    const run = async (query) => {
      const { data, error } = await query;
      if (error) throw error;
      return data;
    };
    const contact = await run(db.from("contacts").select("id, title, background").eq("last_name", `Provider-${MARKER}`).single());
    const contact_id = contact.id;
    const owned = (table) => run(db.from(table).select().eq("contact_id", contact_id));
    if ((await owned("contact_sources")).length === 0) {
      const source = await run(db.from("contact_sources").insert({ source: "provider-edit", source_id: MARKER, contact_id }).select("id").single());
      await run(db.from("contact_research_snapshots").insert({ contact_source_id: source.id, snapshot_key: MARKER, captured_at: new Date().toISOString(), sales_profile: "Synthetic research" }));
      await run(db.from("contact_identifiers").insert({ contact_id, type: "synthetic_id", value: MARKER }));
      await run(db.from("contact_restrictions").insert({ contact_id, source: "manual", reason_code: "requested" }));
    }
    const sources = await owned("contact_sources");
    console.log("contact", contact);
    console.log("protected", {
      sources,
      identifiers: await owned("contact_identifiers"),
      snapshots: await run(db.from("contact_research_snapshots").select().in("contact_source_id", sources.map(({ id }) => id))),
      restrictions: await owned("contact_restrictions"),
    });
    PROTECTED
    ```

12. Reload the record and open the edit form. Set **Title or specialty** to `My title` and press **Add email** and enter `mine-<marker>@example.invalid` with **Type** on **Direct**, but do not save. In a second tab, open the same edit form, set **Title or specialty** to `Their title` and **Background** to `Their background`, and save. Back in the first tab, block requests to `/rest/v1/rpc/get_provider_revision` and press **Save**. A focused alert says that someone else changed the provider and that the latest values could not be loaded. The title and the email are still there.
13. Unblock the requests and press **Retry**. The alert lists `Title: Their title`. The form still has `My title` and the new email, and **Background** now says `Their background`. Run the script of step 11 again: the contact has `Their title`. Close the toast if it is open, press **Save** and reload.
14. The record has `My title`, `Their background` and the new email. The record says `Do not contact: this person asked not to be contacted.` and has no email or phone link. Run the script of step 11 again: the contact id and everything under `protected` are identical to the first output.

Do not activate the phone link.

## Teardown and evidence

Keep sanitized desktop and mobile screenshots of the record after steps 2, 3 and 5, of the form in step 4, of the failed form in step 8, of the row error in step 10, of the alert in step 13 and of the record in step 14. Keep the output of steps 7, 11, 13 and 14, the fixture markers and the tested commit. Discard the lane. The Playwright fixtures reset data, so run `e2e/provider-edit.spec.ts` in a separate test instance from the observation session. `--project=provider-edit --no-deps` runs that spec alone.
