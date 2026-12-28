-- SECURITY DEFINER: a restriction outside the caller's fixture scope still denies the channel.
create or replace function crm_private.is_restricted_channel(kind text, channel_key text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_kind text := kind;
  v_key text := crm_private.channel_key(kind, channel_key);
begin
  if (current_setting('role', true) = 'authenticated' or session_user = 'authenticated')
    and not crm_private.is_crm_member() then
    raise exception 'CRM membership required' using errcode = '42501';
  end if;

  return exists (
    select 1
    from public.contact_channel_entries entry
    where entry.kind = v_kind
      and entry.channel_key = v_key
      and (
        entry.contact_id = any (array(select contact_id from public.contact_restrictions))
        or entry.company_id = any (array(
          select link.company_id
          from public.contact_restrictions restriction
          join (
            select id as contact_id, company_id from public.contacts
            union all
            select contact_id, company_id from public.contact_company_memberships
          ) as link on link.contact_id = restriction.contact_id
        ))
      )
  );
end;
$$;

revoke all on function crm_private.is_restricted_channel(text, text) from public, anon;
grant execute on function crm_private.is_restricted_channel(text, text) to authenticated, service_role;

-- Restrictions only. An eligible channel still needs an approval before anyone uses it.
create or replace view public.contact_outreach_eligibility with (security_invoker = on) as
select
  channel.contact_id,
  channel.scope,
  channel.company_id,
  channel.kind,
  channel.value,
  not (flags.contact_restricted or flags.channel_restricted) as is_eligible,
  case
    when channel.scope = 'shared' and flags.channel_restricted then 'channel_restricted'
    when flags.contact_restricted then 'contact_restricted'
    when flags.channel_restricted then 'channel_restricted'
  end as denial
from public.contact_reachable_channels channel
cross join lateral (
  select
    exists (
      select 1 from public.contact_restrictions restriction where restriction.contact_id = channel.contact_id
    ) as contact_restricted,
    crm_private.is_restricted_channel(channel.kind, channel.value) as channel_restricted
) as flags;

revoke all on public.contact_outreach_eligibility from public, anon, authenticated, service_role;
grant select on public.contact_outreach_eligibility to authenticated, service_role;
