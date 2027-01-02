# Company files

A teammate opens the Files tab of a company, reads which Google Drive files are attached to it, opens one in Google, sets the agreement state of one and removes one from the CRM. The CRM keeps only links, so removing a file leaves it in Google Drive. A signed agreement suggests marking its deal won and never moves the deal. Attaching a file and creating a folder are not part of this journey yet.

## Source paths

- `src/components/atomic-crm/companies/CompanyFiles.tsx`, `useCompanyFiles.ts`, `CompanyShow.tsx`
- `src/components/atomic-crm/providers/supabase/files.ts`
- `src/components/atomic-crm/providers/commons/messages/companies.ts`
- `public.crm_files`, its read policy, `public.remove_crm_file` and `public.set_crm_file_agreement` in `supabase/schemas/13_files.sql`

## How to get to it

Setup: a fresh isolated lane from the skill's Launch section. `factory-setup.sh` and `factory-boot.sh` print the lane's `app_port`, `api_port` and `project_id`. Use them for `<app_port>`, `<api_port>` and `<project_id>` below: 5175, 54341 and `atomic-crm-e2e` on slot 0. Open `http://127.0.0.1:<app_port>/` and sign up a synthetic operator with a unique address at example.invalid. Then seed two companies from the checkout with the operator's address. On a shifted lane slot, run `export VITE_SUPABASE_URL=http://127.0.0.1:<api_port>` first.

```sh
OPERATOR_EMAIL=<email> node --env-file=.env.e2e --input-type=module <<'SEED'
import { createClient } from "@supabase/supabase-js";
const { VITE_SUPABASE_URL: url, SERVICE_ROLE_KEY: key, OPERATOR_EMAIL } = process.env;
if (!["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw new Error("Local lane only");
const db = createClient(url, key, { auth: { persistSession: false } });
const run = async (query) => {
  const { data, error } = await query;
  if (error) throw error;
  return data;
};
const add = (table, row) => run(db.from(table).insert(row).select("id").single());
const marker = crypto.randomUUID().slice(0, 8);
const { id: sales_id } = await run(db.from("sales").select("id").eq("email", OPERATOR_EMAIL).single());
const harbor = await add("companies", { name: `Harbor ${marker}`, sales_id });
const empty = await add("companies", { name: `Empty ${marker}`, sales_id });
const deal = await add("deals", { name: `Harbor pilot ${marker}`, company_id: harbor.id, contact_ids: [], stage: "in-discussion", sales_id, index: 0 });
console.log({ marker, harbor: harbor.id, empty: empty.id, deal: deal.id });
SEED
```

No API role can write `crm_files`, so add the files in the database. The Google account is synthetic and holds no credential:

```sh
docker exec -i supabase_db_<project_id> psql -U postgres -v ON_ERROR_STOP=1 -v marker=<marker> <<'FILES'
insert into public.crm_google_accounts (account_id, account_email, owner_sales_id, capabilities, status, connected_at, fixture_run_id)
select encode(sha256(convert_to('files-' || :'marker' || '@example.invalid', 'UTF8')), 'hex'), 'files-' || :'marker' || '@example.invalid', sales_id, '{https://www.googleapis.com/auth/drive.file}', 'connected', now(), fixture_run_id
from public.companies where name = 'Harbor ' || :'marker';

insert into public.crm_files (google_file_id, name, mime_type, web_view_link, owner_account_id, company_id, deal_id, agreement_state, agreement_set_by_sales_id, agreement_set_at, attached_by_sales_id, attached_at, fixture_run_id)
select 'synthetic-' || file.slug, file.name, file.mime_type, 'https://docs.google.com/' || file.path || '/d/synthetic-' || file.slug || '/edit',
  encode(sha256(convert_to('files-' || :'marker' || '@example.invalid', 'UTF8')), 'hex'), company.id, case when file.state = 'waiting' then deal.id end,
  file.state, case when file.state <> 'none' then company.sales_id end, case when file.state <> 'none' then now() end,
  company.sales_id, now() - file.age, company.fixture_run_id
from public.companies as company
join public.deals as deal on deal.company_id = company.id
cross join (values
  ('agreement', 'Harbor agreement', 'application/vnd.google-apps.document', 'document', 'waiting', interval '0'),
  ('signed', 'Signed copy', 'application/pdf', 'file', 'signed', interval '1 day'),
  ('fees', 'Fee summary', 'application/vnd.google-apps.spreadsheet', 'spreadsheets', 'none', interval '40 days')
) as file (slug, name, mime_type, path, state, age)
where company.name = 'Harbor ' || :'marker';
FILES
```

This is the independent read. It lists three files for Harbor, and none for Empty:

```sh
docker exec -i supabase_db_<project_id> psql -U postgres -v ON_ERROR_STOP=1 -v marker=<marker> <<'READ'
select company.name as company, file.name, file.agreement_state, file.deal_id, file.web_view_link
from public.companies as company
left join public.crm_files as file on file.company_id = company.id
where company.name in ('Harbor ' || :'marker', 'Empty ' || :'marker')
order by company.name, file.attached_at desc;
READ
```

Run the steps at 1280×800 and at 390×844, in the light and the dark theme, signed in as the operator.

1. Open `http://127.0.0.1:<app_port>/#/companies/<empty>/show/files`. The selected tab reads `Files 0`. The page says `No files yet` and `Files stay in Google Drive. The CRM keeps only a link to each one.` It shows no table.
2. Open `http://127.0.0.1:<app_port>/#/companies/<harbor>/show/files`. The selected tab reads `Files 3`. The rows match the independent read, newest first:
   - `Harbor agreement`, `Google Docs`, `Waiting for signature`, the deal `Harbor pilot <marker>` and `Today`
   - `Signed copy`, `PDF`, `Signed`, no deal and `Yesterday`
   - `Fee summary`, `Google Sheets`, `No agreement`, no deal and a date

   At 1280 px the columns are File, Status, Deal and Attached, then a button that removes the file. At 390 px the deal and the date are under the file's type, and the button stays. The page shows no **Mark won** link: `Signed copy` is signed but has no deal.
3. Read each file link from the page, without opening it. Its `href` is the `web_view_link` of the independent read and starts with `https://docs.google.com/`. It has `target="_blank"` and `rel="noopener noreferrer"`.
4. Press the deal's name. Its deal opens in the CRM. Go back.
5. Move to **Agreement state for Harbor agreement: Waiting for signature** with Tab and press Enter. A menu lists `No agreement`, `Draft`, `Waiting for signature` and `Signed`, with a check on `Waiting for signature`. Choose **Signed** with the arrow keys and Enter. The menu closes and the focus is back on its button.
6. The `Harbor agreement` row reads `Signed`. Above the table, a suggestion reads `Agreement signed for Harbor pilot <marker>. Mark the deal won when you are ready.` Its **Mark won** link has an `href` that ends in `/deals/<deal>/show`. There is one suggestion.
7. Reload the page. The row still reads `Signed` and the suggestion is still there. Run the agreement read below.
8. Press **Mark won**. The sheet of `Harbor pilot <marker>` opens and shows the deal in In discussion. Change nothing and go back.
9. Block requests to `/rest/v1/crm_files` in the browser and reload. After a few seconds, the page says `Files could not be loaded.` with **Retry**, and does not say `No files yet`. Unblock them and press **Retry** with the keyboard: the three rows and the suggestion come back, and Tab moves to **Mark won**, then to the first file.
10. Press **Remove Fee summary from the CRM**. A dialog asks `Remove from the CRM? The file stays in Google Drive.` Press **Cancel** with the keyboard. The dialog closes, the focus is back on the pressed button and the tab still reads `Files 3`.
11. Press **Remove Fee summary from the CRM** again, then **Remove**. The notice reads `Removed from the CRM. The file stays in Google Drive.` The `Fee summary` row is gone and the tab reads `Files 2`.
12. Reload the page. It still shows only `Harbor agreement` and `Signed copy`, and the tab reads `Files 2`.
13. Run the independent read again: Harbor has two files, without `Fee summary`. Then run the removal read below.
14. On every page above and in the dialog, all text is readable and nothing scrolls sideways.

The steps change an agreement and remove a file. Seed a new marker before each further size or theme. Or set `Harbor agreement` back to `Waiting for signature` from its menu, which removes the suggestion, and repeat only steps 5 to 8, then open and cancel the dialog.

This is the agreement read. The file is signed by a person and the deal has not moved (`signed`, `t`, `in-discussion`), and only signed-in people may call the function (`f`, `f`, `t`):

```sh
docker exec -i supabase_db_<project_id> psql -U postgres -v ON_ERROR_STOP=1 -v marker=<marker> <<'AGREEMENT'
select file.agreement_state, file.agreement_set_by_sales_id is not null as has_setter, deal.stage,
  has_function_privilege('anon', 'public.set_crm_file_agreement(bigint, text)', 'execute') as anon,
  has_function_privilege('service_role', 'public.set_crm_file_agreement(bigint, text)', 'execute') as service_role,
  has_function_privilege('authenticated', 'public.set_crm_file_agreement(bigint, text)', 'execute') as authenticated
from public.crm_files as file
join public.deals as deal on deal.id = file.deal_id
join public.companies as company on company.id = file.company_id
where company.name = 'Harbor ' || :'marker' and file.name = 'Harbor agreement';
AGREEMENT
```

This is the removal read. The company, the deal and the Google account are still there (`1`, `1`, `1`), and only signed-in people may call the function (`f`, `f`, `t`):

```sh
docker exec -i supabase_db_<project_id> psql -U postgres -v ON_ERROR_STOP=1 -v marker=<marker> <<'REMOVED'
select
  (select count(*) from public.companies where name = 'Harbor ' || :'marker') as companies,
  (select count(*) from public.deals where name = 'Harbor pilot ' || :'marker') as deals,
  (select count(*) from public.crm_google_accounts where account_email = 'files-' || :'marker' || '@example.invalid') as accounts,
  has_function_privilege('anon', 'public.remove_crm_file(bigint)', 'execute') as anon,
  has_function_privilege('service_role', 'public.remove_crm_file(bigint)', 'execute') as service_role,
  has_function_privilege('authenticated', 'public.remove_crm_file(bigint)', 'execute') as authenticated;
REMOVED
```

Never open a file link: the lane sends nothing to Google.

## Teardown and evidence

Keep sanitized screenshots of the empty state and of the three files at both sizes and in both themes, and one of the failed load, the open agreement menu, the suggestion, the dialog and the list after the removal. Also keep the link attributes, both independent reads, the agreement read, the removal read, the fixture marker and the tested commit. Then delete the fixtures by marker, or discard the lane.

```sh
docker exec -i supabase_db_<project_id> psql -U postgres -v ON_ERROR_STOP=1 -v marker=<marker> <<'CLEAN'
delete from public.deals where name = 'Harbor pilot ' || :'marker';
delete from public.companies where name in ('Harbor ' || :'marker', 'Empty ' || :'marker');
delete from public.crm_google_accounts where account_email = 'files-' || :'marker' || '@example.invalid';
CLEAN
```
