# Deal pipeline

## Source paths

- `src/components/atomic-crm/deals/DealList.tsx`, `DealListContent.tsx`, `DealColumn.tsx`, `DealCard.tsx`, `dealBoard.ts`
- `src/components/atomic-crm/deals/DealShow.tsx`, `DealSheetHeader.tsx`, `DealStageActions.tsx`, `DealOutcome.tsx`, `DealCreate.tsx`, `DealEdit.tsx`, `DealDialog.tsx`, `DealInputs.tsx`, `stages.ts`, `DealParticipants.tsx`, `useDealParticipants.ts`
- `src/components/atomic-crm/providers/supabase/deal-pipeline.ts`
- `public.link_deal_participant`, `public.move_deal_stage` and `crm_private.set_deal_estimate` in `supabase/schemas/02_functions.sql`
- `e2e/deal-pipeline.spec.ts`

## How to get to it

Setup: a fresh isolated lane from the skill's Launch section. `factory-setup.sh` and `factory-boot.sh` print the lane's `app_port` and `api_port`. Use them for `<app_port>` and `<api_port>` below: 5175 and 54341 on slot 0, 5176 and 54361 on slot 1. Open `http://127.0.0.1:<app_port>/` and sign up a synthetic operator with a unique address at example.invalid. On a shifted lane slot, run `export VITE_SUPABASE_URL=http://127.0.0.1:<api_port>` first.

Run the seed from the checkout before each screen size. It deletes every deal in the lane, then adds one practice with three doctors. Logged interest opens one Initial deal each for Avery and Blake. Casey has no deal. It also replaces the lane's saved task types with a set that includes a custom `Site visit`.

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
const now = new Date().toISOString();
await run(db.from("deals").delete().not("id", "is", null));
await run(db.from("configuration").upsert({ id: 1, config: { taskTypes: [{ value: "none", label: "None" }, { value: "call", label: "Call" }, { value: "site-visit", label: "Site visit" }] } }));
const { id: sales_id } = await run(db.from("sales").select("id").limit(1).single());
const { id: company_id } = await add("companies", { name: `Harbor ${marker}`, sales_id });
const doctor = (first_name) =>
  add("contacts", { first_name, last_name: `Doctor-${marker}`, title: "", company_id, sales_id, first_seen: now, last_seen: now, tags: [], email_jsonb: [], phone_jsonb: [] });
const logInterest = async ({ id }) => {
  const event = { source: "manual", source_event_id: `interest-${id}`, channel: "call", direction: "inbound", occurred_at: now, summary: "Asked for an agreement", contact_id: id, interest: "expressed" };
  return (await run(db.rpc("log_crm_interest", { p_event: event }).single())).deal_id;
};
const [avery, blake, casey] = [await doctor("Avery"), await doctor("Blake"), await doctor("Casey")];
console.log({ marker, contacts: { avery: avery.id, blake: blake.id, casey: casey.id }, averyDeal: await logInterest(avery), blakeDeal: await logInterest(blake) });
SEED
```

Run every step at 1280×800 and 390×844. On mobile, open the board from **Deals** on the More page. The board scrolls sideways.

1. Open `http://127.0.0.1:<app_port>/#/deals`. Initial reads `2 deals`, and each card is named `Harbor <marker>`. In discussion, Won and Lost read `0 deals`.
2. Open Avery's deal at `/#/deals/<averyDeal>/show`. A sheet named after the deal opens over the dimmed board: 600 px wide from the right at 1280×800, the whole screen at 390×844. Its header has the Harbor company, the deal name, **Edit**, **More deal actions** and **Close deal**. Under **Participants** there is one row, with Avery's avatar and name. Press **Add**, select Blake under **Add someone from this practice** and press **Add participant**. Blake's row appears below Avery's. Each row is a link that opens `/#/contacts/<id>/show` for that doctor.
3. Press **Close deal** in the sheet. Initial reads `1 deal`, with one `Harbor <marker>` card. Blake's separate card is gone.
4. Press **New Deal**. The **New deal** form asks for no estimate, budget or dollar amount. Name it `Casey agreement`, select the Harbor company, type 15 in **Fee, % of wins**, choose `1 year` in **Term**, select the contact Casey, and save. Initial reads `2 deals`. Open Casey's deal from its card. The sheet reads `15% of wins` and `1 year contract`, and shows no **Yearly estimate**. Reload and press **Edit** in the sheet header: both values are still there. Press **Cancel** to go back to the sheet.
5. Move the `Harbor <marker>` card to In discussion with only the keyboard: Tab to it, then press Space, the right arrow and Space. Focus stays visible.
6. Reload. In discussion reads `1 deal`, with the `Harbor <marker>` card. Initial reads `1 deal`, with the `Casey agreement` card.
7. Click each card to open its sheet, and close it with **Close deal**. Focus returns to the card. The first sheet links to Avery and Blake and the second to Casey. Each link opens `/#/contacts/<id>/show` for that doctor.
8. Read the saved deals outside the browser. There are two rows: `averyDeal` in `in-discussion` with Avery's and Blake's ids, and Casey's in `initial`, with `fee_percent` 15, `term_months` 12 and a null `amount`. `blakeDeal` is gone.

   ```sh
   node --env-file=.env.e2e --input-type=module -e '
   import { createClient } from "@supabase/supabase-js";
   const db = createClient(process.env.VITE_SUPABASE_URL, process.env.SERVICE_ROLE_KEY, { auth: { persistSession: false } });
   console.log((await db.from("deals").select("id, name, stage, contact_ids, fee_percent, term_months, amount").order("id")).data);'
   ```

9. Log out, from the user menu on desktop and from `/#/settings` on mobile. This empties the records that the mobile app saves for offline use. Block requests to `/rest/v1/deals` in the browser, sign in again as the same operator and open `/#/deals`. The page shows `Deals could not be loaded.` and **Retry**, not the empty board. Unblock them and press **Retry**: both cards come back.
10. On mobile only, wait two seconds for the app to save the loaded board, then block `/rest/v1/deals` again and reload. Both cards stay on the board, from the saved records, and **Retry** does not appear. On desktop nothing is saved, so the same reload shows the error from step 9. Unblock the requests.

Then mark one deal won and the other lost, at the same two sizes. `<caseyDeal>` is the id of Casey's row from step 8.

11. Open Avery's deal at `/#/deals/<averyDeal>/show`. In the sheet, press **Mark won**, then **Mark won** in the form with both fields empty. **Signature date** and **Signature evidence** each read `Required`. Press **Cancel**. Press **Mark lost**, then **Mark lost** in the form with the field empty: **Lost reason** reads `Required`. Press **Cancel**. The progress still marks **In discussion** as the current step, with `Now`.
12. Press **Close deal**. Move Avery's card to Won with the keyboard, as in step 5. At 390px, first scroll the board until Won is in view. The card goes back to In discussion, and a notice says to open the deal and use **Mark won**. The read in step 14 shows `in-discussion` and no signature at this point.
13. Open Avery's deal and press **Mark won**. Enter the **Signature date** 2026-01-15 and `Countersigned agreement on file`, and press **Mark won**. Open Casey's deal at `/#/deals/<caseyDeal>/show`, press **Mark lost**, enter `Chose another vendor` and press **Mark lost** in the form. Reload each deal. In Avery's sheet, the **Won** step is dated `Jan 15`, with the year once it is no longer the current one. The evidence shows, **Onboarded** and **First use** have no date, and **Mark onboarded** is the only action. Casey's sheet shows the lost reason and no action. Neither offers another stage.
14. In Avery's deal sheet, press **Edit**. The stage is text, not a menu. Press **Cancel** to go back to the deal. Press **Mark onboarded**, enter 2026-02-10 and save. The **Onboarded** step is dated `Feb 10`, **First use** still has no date, and **Record first use** replaces **Mark onboarded**. Read the saved rows with the command below: `first_used_on` is null. Press **Record first use**, enter 2026-03-05 and save. Both steps are dated, no action is left, and the stage is still Won. Casey's row still has the fee and term from step 4. Read the saved rows outside the browser:

    ```sh
    node --env-file=.env.e2e --input-type=module -e '
    import { createClient } from "@supabase/supabase-js";
    const db = createClient(process.env.VITE_SUPABASE_URL, process.env.SERVICE_ROLE_KEY, { auth: { persistSession: false } });
    console.log((await db.from("deals").select("id, stage, signed_on, signature_evidence, lost_reason, onboarded_on, first_used_on, fee_percent, term_months").order("id")).data);
    console.log((await db.from("configuration").select("config").single()).data.config.taskTypes);'
    ```

15. Open Avery's contact at `/#/contacts/<avery>/show`. Press **Add task** on desktop, or **Create** then **Task** on mobile. **Type** still offers `Site visit`, and the saved task types still include it.

## Teardown and evidence

Keep sanitized desktop and mobile screenshots of the first board, Avery's deal before and after adding Blake, the board after the reload, both open deals, the refused unsigned win, the reloaded Won and Lost deals, both adoption dates and the task types. Keep the saved rows, the fixture marker and the tested commit. Discard the lane. The Playwright fixtures reset data, so run `e2e/deal-pipeline.spec.ts` in a separate test instance from the observation session.
