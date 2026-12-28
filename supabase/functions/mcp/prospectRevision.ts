const channelsBy = (owner: "contact_id" | "company_id", ids: string) => `
  select ${owner} as id, jsonb_agg(distinct jsonb_build_array(kind, channel_key)) as channels
  from public.contact_channel_entries
  where ${owner} = any (${ids}) and retired_at is null
  group by ${owner}`;

// Covers only what save_prospect can edit, so activity such as a new note does
// not make an edit stale. Both arguments are SQL expressions of type bigint[].
export const revisionsSql = (providerIds: string, organizationIds: string) => `
select 'provider' as type, contact.id, md5(jsonb_build_array(
  contact.first_name, contact.last_name, contact.title, contact.company_id,
  account.accounts, channel.channels, research.research
)::text) as revision
from public.contacts contact
left join (
  select contact_id as id, jsonb_agg(jsonb_build_array(company_id, role) order by company_id) as accounts
  from public.contact_company_memberships
  where contact_id = any (${providerIds})
  group by contact_id
) as account using (id)
left join (${channelsBy("contact_id", providerIds)}) as channel using (id)
left join (
  select contact_id as id, jsonb_agg(
    jsonb_build_array(source, source_id, sales_profile, in_working_cohort, relationship_flags)
    order by source, source_id
  ) as research
  from public.contact_research
  where contact_id = any (${providerIds})
  group by contact_id
) as research using (id)
where contact.id = any (${providerIds})
union all
select 'organization', company.id, md5(jsonb_build_array(company.name, channel.channels)::text)
from public.companies company
left join (${channelsBy("company_id", organizationIds)}) as channel using (id)
where company.id = any (${organizationIds})`;
