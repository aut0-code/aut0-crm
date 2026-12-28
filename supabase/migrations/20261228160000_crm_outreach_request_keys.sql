alter table public.crm_request_keys
  drop constraint if exists crm_request_keys_result_entity_type_check;
alter table public.crm_request_keys
  add constraint crm_request_keys_result_entity_type_check
  check (result_entity_type in (
    'companies', 'contacts', 'contact_notes', 'deals', 'deal_notes',
    'tasks', 'tags', 'sales', 'configuration', 'crm_activity_events', 'crm_outreach_draft_revisions'
  ));
