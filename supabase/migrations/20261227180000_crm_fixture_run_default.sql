alter table public.companies alter column fixture_run_id set default crm_private.current_fixture_run_id();
alter table public.contacts alter column fixture_run_id set default crm_private.current_fixture_run_id();
alter table public.contact_notes alter column fixture_run_id set default crm_private.current_fixture_run_id();
alter table public.deals alter column fixture_run_id set default crm_private.current_fixture_run_id();
alter table public.deal_notes alter column fixture_run_id set default crm_private.current_fixture_run_id();
alter table public.tasks alter column fixture_run_id set default crm_private.current_fixture_run_id();
alter table public.tags alter column fixture_run_id set default crm_private.current_fixture_run_id();
