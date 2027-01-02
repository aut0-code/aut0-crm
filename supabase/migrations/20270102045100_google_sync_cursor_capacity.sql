alter table public.crm_google_sync_cursors
  drop constraint crm_google_sync_cursors_checkpoint_check,
  drop constraint crm_google_sync_cursors_page_token_check,
  add constraint crm_google_sync_cursors_checkpoint_check
    check (checkpoint ~ '^[A-Za-z0-9._~+/=-]+$' and length(checkpoint) <= 1089),
  add constraint crm_google_sync_cursors_page_token_check
    check (page_token ~ '^[A-Za-z0-9._~+/=-]+$' and length(page_token) <= 1089);
