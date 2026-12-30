import type { McpServer } from "npm:@modelcontextprotocol/server@2.3.1";
import { z } from "npm:zod@^4.3.6";
import { revisionsSql } from "../prospectRevision.ts";
import type { CrmTool } from "../registry.ts";
import type { RlsPostgres } from "../rlsPostgres.ts";
import { logToolError, toolError } from "../toolErrors.ts";

export type ProspectType = "organization" | "provider";

interface Prospect {
  type: ProspectType;
  id: number;
  revision: string;
  name: string | null;
  matched_on: string[];
  accounts: { organization_id: number; name: string; role: string | null }[];
  channels: {
    kind: "email" | "phone";
    scope: "direct" | "shared";
    organization_id: number | null;
    suppressed: boolean;
  }[];
  contactable: boolean;
  suppressed: boolean;
  company_type?: "provider" | "rcm";
  current_vendor?: string | null;
}

export interface ProspectPage {
  ambiguous: boolean;
  candidates: Prospect[];
  next_cursor: string | null;
}

const CHANNEL_MATCHES = `
  select 'provider' as type, contact_id as id,
    case when retired_at is null then 'direct_channel' else 'former_channel' end as matched_on
  from channel_owners where contact_id is not null
  union all
  select 'organization', company_id,
    case when retired_at is null then 'practice_channel' else 'former_channel' end
  from channel_owners where company_id is not null
  union all
  select 'provider', links.contact_id,
    case when retired_at is null then 'shared_channel' else 'former_channel' end
  from channel_owners join links using (company_id)`;

const SEARCHES = {
  business_name: `
    select 'organization' as type, id, 'business_name' as matched_on
    from businesses
    union all
    select 'provider', links.contact_id, 'business_name'
    from businesses join links on links.company_id = businesses.id`,
  provider_id: `
    select 'provider' as type, id, 'id' as matched_on
    from public.contacts where id = $1::bigint`,
  organization_id: `
    select 'organization' as type, id, 'id' as matched_on
    from public.companies where id = $1::bigint`,
  external_id: `
    select 'provider' as type, contact_id as id, 'external_id' as matched_on
    from public.contact_sources where source_id = $1
    union all
    select 'provider', contact_id, 'external_id'
    from public.contact_identifiers where value = $1`,
  email: CHANNEL_MATCHES,
  phone: CHANNEL_MATCHES,
};

type SearchField = keyof typeof SEARCHES;

const SEARCH_FIELDS = Object.keys(SEARCHES) as SearchField[];

const SEARCH_SOURCES: Partial<Record<SearchField, string>> = {
  business_name: `businesses as (
    select id from public.companies
    where position(lower($1) in lower(name)) > 0
  ),`,
  email: channelOwners("email"),
  phone: channelOwners("phone"),
};

function channelOwners(kind: "email" | "phone") {
  return `channel_owners as (
    select contact_id, company_id, retired_at
    from public.contact_channel_entries
    where kind = '${kind}' and channel_key = crm_private.channel_key('${kind}', $1)
  ),`;
}

// Reads channels once and for the returned page only: the channel views scan every
// record, and each channel costs a restriction check.
const searchSql = (field: SearchField) => `
with links as (
  select id as contact_id, company_id from public.contacts where company_id is not null
  union
  select contact_id, company_id from public.contact_company_memberships
),
${SEARCH_SOURCES[field] ?? ""}
matched as (
  select type, id, array_agg(distinct matched_on order by matched_on) as matched_on
  from (${SEARCHES[field]}) as matches
  group by type, id
),
remaining as (
  select *, row_number() over (order by type, id) as position
  from matched
  where $2::text is null or (type, id) > ($2::text, $3::bigint)
),
page as materialized (
  select * from remaining where position <= $4::int
),
page_channels as (
  select 'provider' as type, contact_id as id, jsonb_agg(distinct jsonb_build_object(
    'kind', kind, 'scope', scope, 'organization_id', company_id, 'suppressed', not is_eligible
  )) as channels
  from public.contact_outreach_eligibility
  where contact_id = any (array(select id from page where type = 'provider'))
  group by contact_id
  union all
  select 'organization', company_id, jsonb_agg(distinct jsonb_build_object(
    'kind', kind, 'scope', 'shared', 'organization_id', company_id,
    'suppressed', crm_private.is_restricted_channel(kind, value)
  ))
  from public.contact_channel_entries
  where company_id = any (array(select id from page where type = 'organization'))
    and retired_at is null
  group by company_id
),
detailed as (
  select
    page.*,
    (
      select nullif(concat_ws(' ', first_name, last_name), '')
      from public.contacts where id = page.id
    ) as name,
    (
      select coalesce(jsonb_agg(jsonb_build_object(
        'organization_id', company.id, 'name', company.name, 'role', membership.role
      ) order by company.id), '[]')
      from links
      join public.companies company on company.id = links.company_id
      left join public.contact_company_memberships membership
        on membership.contact_id = links.contact_id and membership.company_id = links.company_id
      where links.contact_id = page.id
    ) as accounts,
    exists (
      select 1 from public.contact_restrictions where contact_id = page.id
    ) as is_restricted,
    null as company_type,
    null as current_vendor
  from page where type = 'provider'
  union all
  select
    page.*,
    organization.name,
    (
      select coalesce(jsonb_agg(jsonb_build_object(
        'organization_id', company.id, 'name', company.name, 'role', linked.role
      ) order by company.id, linked.role), '[]')
      from (
        select rcm_company_id as company_id, 'rcm_firm' as role
        from public.rcm_practice_links where practice_company_id = page.id
        union all
        select practice_company_id, 'practice'
        from public.rcm_practice_links where rcm_company_id = page.id
      ) as linked
      join public.companies company on company.id = linked.company_id
    ),
    false,
    organization.company_type,
    organization.vendor_name
  from page
  left join public.companies organization on organization.id = page.id
  where type = 'organization'
),
revisions as (${revisionsSql(
  "array(select id from page where type = 'provider')",
  "array(select id from page where type = 'organization')",
)}),
described as (
  select detailed.*, revisions.revision, coalesce(page_channels.channels, '[]') as channels
  from detailed
  join revisions using (type, id)
  left join page_channels using (type, id)
)
select
  (
    select count(*) filter (where type = 'provider') > 1
      or count(*) filter (where type = 'organization') > 1
      or coalesce(bool_or(matched_on && array['shared_channel', 'former_channel']), false)
    from matched
  ) as ambiguous,
  (select count(*) from remaining) > $4::int as has_more,
  (
    select coalesce(jsonb_agg(jsonb_build_object(
      'type', type,
      'id', id,
      'revision', revision,
      'name', name,
      'matched_on', matched_on,
      'accounts', accounts,
      'channels', channels,
      'contactable', channels @> '[{"suppressed": false}]',
      'suppressed', is_restricted
        or (channels <> '[]' and not channels @> '[{"suppressed": false}]')
    ) || case when type = 'organization'
      then jsonb_build_object('company_type', company_type, 'current_vendor', current_vendor)
      else '{}'
    end order by position), '[]')
    from described
  ) as candidates
`;

const PHONE_DIGITS = { min: 7, max: 20 };
const CURSOR = /^(organization|provider):(\d{1,15})$/;

export const recordId = z.number().int().positive();

export const emailAddress = z
  .string()
  .trim()
  .regex(/^[^\s@]+@[^\s@]+$/, "Provide one email address");

export const phoneNumber = z.string().refine((phone) => {
  const digits = phone.replace(/\D/g, "").length;
  return digits >= PHONE_DIGITS.min && digits <= PHONE_DIGITS.max;
}, `Provide a phone number of ${PHONE_DIGITS.min} to ${PHONE_DIGITS.max} digits`);

const inputSchema = z
  .object({
    business_name: z
      .string()
      .trim()
      .min(2)
      .max(200)
      .optional()
      .describe(
        "Business name or part of it, in any case. Returns the businesses and their providers",
      ),
    provider_id: recordId.optional().describe("CRM id of a provider (contact)"),
    organization_id: recordId
      .optional()
      .describe("CRM id of an organization (company)"),
    external_id: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .optional()
      .describe(
        "Exact ID from a source system, such as the prospect ID of the workbook, or an NPI",
      ),
    email: emailAddress
      .optional()
      .describe("Email address of a provider or a practice"),
    phone: phoneNumber
      .optional()
      .describe(
        "Phone number in any format, either a provider's own or a shared practice number",
      ),
    cursor: z
      .string()
      .regex(CURSOR, "Pass the next_cursor of the previous page unchanged")
      .optional()
      .describe("next_cursor of the previous page, with the same search"),
    limit: z
      .number()
      .int()
      .min(1)
      .max(50)
      .default(20)
      .describe("Maximum number of candidates to return"),
  })
  .refine(
    (input) =>
      SEARCH_FIELDS.filter((field) => input[field] !== undefined).length === 1,
    `Provide exactly one of ${SEARCH_FIELDS.join(", ")}`,
  );

type SearchInput = z.infer<typeof inputSchema>;

async function searchProspects(
  postgres: RlsPostgres,
  field: SearchField,
  input: SearchInput,
): Promise<ProspectPage> {
  const [, afterType = null, afterId = null] =
    input.cursor?.match(CURSOR) ?? [];
  const [row] = (await postgres.query(
    searchSql(field),
    [String(input[field]), afterType, afterId, input.limit],
    { readOnly: true },
  )) as { ambiguous: boolean; has_more: boolean; candidates: Prospect[] }[];
  const last = row.candidates.at(-1);
  return {
    ambiguous: row.ambiguous,
    candidates: row.candidates,
    next_cursor: row.has_more && last ? `${last.type}:${last.id}` : null,
  };
}

export const findProspects: CrmTool<
  McpServer,
  { postgres: RlsPostgres; userId: string }
> = {
  name: "find_prospects",
  action: "read",
  register(server, { postgres, userId }) {
    server.registerTool(
      "find_prospects",
      {
        title: "Find Prospects",
        description: `Find the providers and organizations the user can access. Search by exactly one of ${SEARCH_FIELDS.join(", ")}.

Each candidate has a stable type and id, the reasons it matched, its account links, its channel types, and two flags. contactable means at least one channel is not suppressed. suppressed means do not contact, and contactable is then always false. A channel can also be suppressed on its own. revision identifies the state you read: pass it to save_prospect to edit the record. An organization also has its company_type, provider or rcm (a billing company), and current_vendor, the name of the outside vendor it uses today, or null.

When ambiguous is true, the search does not identify one provider: a shared practice number or a former channel never tells which provider it reached. Do not pick a candidate. Ask the user, or search by provider_id, external_id or a direct channel.

An empty result means that no record the user can access matches.`,
        inputSchema,
        annotations: { readOnlyHint: true },
      },
      async (input) => {
        const field = SEARCH_FIELDS.find((name) => input[name] !== undefined)!;
        // eslint-disable-next-line no-console
        console.log(
          `[MCP find_prospects] user=${userId} by=${field} limit=${input.limit}`,
        );
        try {
          const page = await searchProspects(postgres, field, input);
          return {
            content: [{ type: "text" as const, text: JSON.stringify(page) }],
            structuredContent: { ...page },
          };
        } catch (error) {
          logToolError("find_prospects", userId, error);
          return toolError(
            "Error: could not search prospects. Try again, with a smaller limit if it keeps failing.",
          );
        }
      },
    );
  },
};
