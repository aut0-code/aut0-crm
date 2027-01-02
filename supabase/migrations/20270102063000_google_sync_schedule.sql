create or replace function crm_private.release_google_sync_stream(
  p_account_id text,
  p_source text,
  p_lease_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz;
begin
  perform 1 from public.crm_google_sync_cursors as cursors
  where cursors.account_id = p_account_id and cursors.source = p_source
  for update;
  v_now := clock_timestamp();

  update public.crm_google_sync_cursors as cursors set
    status = 'idle',
    lease_id = null,
    lease_expires_at = null,
    updated_at = v_now
  where cursors.account_id = p_account_id
    and cursors.source = p_source
    and cursors.lease_id = p_lease_id
    and cursors.lease_expires_at > v_now;

  if not found then
    raise exception using
      errcode = '42501',
      message = 'sync lease lost',
      hint = 'crm_sync_lease_lost';
  end if;
end;
$$;

revoke all on function crm_private.release_google_sync_stream(text, text, uuid) from public, anon, authenticated;
grant execute on function crm_private.release_google_sync_stream(text, text, uuid) to service_role;
