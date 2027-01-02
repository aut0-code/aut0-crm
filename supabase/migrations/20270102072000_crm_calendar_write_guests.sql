-- The addresses that the person confirmed. A retry may not invite any others.
alter table crm_private.calendar_write_requests
  add column guest_emails_hash text
    constraint calendar_write_requests_guest_emails_hash_check check (guest_emails_hash ~ '^[0-9a-f]{64}$');
