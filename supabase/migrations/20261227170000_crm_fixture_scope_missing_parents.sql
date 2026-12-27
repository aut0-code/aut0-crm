create or replace function crm_private.assert_fixture_scope(parent_table regclass, parent_ids bigint[], run_id text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  expected_ids bigint[] := array(select distinct id from unnest(parent_ids) as id where id is not null);
  found_count bigint;
  in_scope_count bigint;
begin
  if cardinality(expected_ids) = 0 then
    return;
  end if;

  -- Foreign keys are checked after this trigger. The key share lock keeps each parent
  -- from being deleted and recreated in another scope before then.
  execute format(
    'select count(*), count(*) filter (where fixture_run_id is not distinct from $2)
     from (select fixture_run_id from %s where id = any($1) for key share) as parents',
    parent_table
  ) into found_count, in_scope_count using expected_ids, run_id;

  if in_scope_count < found_count then
    raise exception 'Cross-scope reference to %', parent_table using errcode = '42501';
  end if;

  if found_count < cardinality(expected_ids) then
    raise exception 'Missing parent reference to %', parent_table using errcode = '23503';
  end if;
end;
$$;

revoke all on function crm_private.assert_fixture_scope(regclass, bigint[], text) from public, anon, authenticated, service_role;

create or replace function crm_private.enforce_fixture_scope()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  -- A fixture write that changes an id list must name only existing parents, kept ids included.
  -- Deleting tags is exempt: handle_tag_deleted removes them from contacts one at a time.
  checks_whole_list boolean := new.fixture_run_id is not null and pg_trigger_depth() = 1;
begin
  if tg_op = 'UPDATE' and old.fixture_run_id is distinct from new.fixture_run_id then
    raise exception 'Cannot change fixture_run_id' using errcode = '42501';
  end if;

  -- OLD is null on insert, so every id counts as added.
  if tg_table_name <> 'tags' then
    perform crm_private.assert_fixture_scope(
      'public.sales', array(select new.sales_id except select old.sales_id), new.fixture_run_id);
  end if;

  if tg_table_name in ('contacts', 'deals') then
    perform crm_private.assert_fixture_scope(
      'public.companies', array(select new.company_id except select old.company_id), new.fixture_run_id);
  end if;

  if tg_table_name = 'contacts' then
    perform crm_private.assert_fixture_scope(
      'public.tags',
      case when checks_whole_list and new.tags is distinct from old.tags then new.tags
        else array(select unnest(new.tags) except select unnest(old.tags)) end,
      new.fixture_run_id);
  elsif tg_table_name = 'deals' then
    perform crm_private.assert_fixture_scope(
      'public.contacts',
      case when checks_whole_list and new.contact_ids is distinct from old.contact_ids then new.contact_ids
        else array(select unnest(new.contact_ids) except select unnest(old.contact_ids)) end,
      new.fixture_run_id);
  elsif tg_table_name in ('contact_notes', 'tasks') then
    perform crm_private.assert_fixture_scope(
      'public.contacts', array(select new.contact_id except select old.contact_id), new.fixture_run_id);
  elsif tg_table_name = 'deal_notes' then
    perform crm_private.assert_fixture_scope(
      'public.deals', array(select new.deal_id except select old.deal_id), new.fixture_run_id);
  end if;

  return new;
end;
$$;

revoke all on function crm_private.enforce_fixture_scope() from public, anon, authenticated, service_role;
