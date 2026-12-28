alter policy "CRM members manage contact sources" on public.contact_sources
  using (
    (select crm_private.is_crm_member())
    and exists (
      select 1 from public.contacts c
      where c.id = contact_sources.contact_id
        and c.fixture_run_id is not distinct from (select crm_private.current_fixture_run_id())
    )
  )
  with check (
    (select crm_private.is_crm_member())
    and exists (
      select 1 from public.contacts c
      where c.id = contact_sources.contact_id
        and c.fixture_run_id is not distinct from (select crm_private.current_fixture_run_id())
    )
  );

alter policy "CRM members manage contact identifiers" on public.contact_identifiers
  using (
    (select crm_private.is_crm_member())
    and exists (
      select 1 from public.contacts c
      where c.id = contact_identifiers.contact_id
        and c.fixture_run_id is not distinct from (select crm_private.current_fixture_run_id())
    )
  )
  with check (
    (select crm_private.is_crm_member())
    and exists (
      select 1 from public.contacts c
      where c.id = contact_identifiers.contact_id
        and c.fixture_run_id is not distinct from (select crm_private.current_fixture_run_id())
    )
  );
