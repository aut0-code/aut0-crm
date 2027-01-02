import type { StagedRow } from "./parse.ts";
import type { Connection } from "./preview.ts";

export type AppliedRow = {
  sourceId: string;
  practice: string | null;
  values: StagedRow<"master">["values"];
};

type Denial = "contact_restricted" | "channel_restricted";

type StoredChannel = {
  sourceId: string;
  scope: "direct" | "shared";
  channel: string;
  isRetired: boolean;
  isEligible: boolean | null;
  denial: Denial | null;
  isContactRestricted: boolean;
  isChannelRestricted: boolean;
};

// `restricted` starts from the workbook's flags, not from the import's own restrictions, which are under test.
// Restrictions from elsewhere in the CRM count too, because they may deny a channel the workbook allows.
// So do the denials of a quarantined row that the workbook does not flag: a CRM restriction caused them.
const STORED_CHANNELS = `
  with applied as (
    select trace.source_id, origin.contact_id, batch.applied_at
    from public.crm_import_batches batch
    join public.crm_import_batch_rows trace on trace.batch_id = batch.id and trace.sheet = 'master'
    join public.contact_sources origin on origin.id = trace.contact_source_id
    where batch.id = $1::bigint
  ),
  link as (
    select id as contact_id, company_id from public.contacts where company_id is not null
    union
    select contact_id, company_id from public.contact_company_memberships
  ),
  restricted as (
    select contact_id from applied where source_id = any($2::text[])
    union
    select contact_id from public.contact_restrictions
    where not (source = 'import' and reason_code = 'source_flag' and contact_id in (select contact_id from applied))
  ),
  entry as materialized (
    select contact_id, company_id, kind, channel_key, retired_at from public.contact_channel_entries
  ),
  restricted_channel as (
    select kind, channel_key from entry where contact_id in (select contact_id from restricted)
    union
    select kind, channel_key from entry
    where company_id in (select company_id from link join restricted using (contact_id))
    union
    select entry.kind, entry.channel_key
    from public.crm_import_batch_rows denied
    join entry on entry.company_id = denied.denied_company_id
      or entry.kind || ':' || entry.channel_key = any(denied.denied_channels)
    where denied.denied_channels is not null
      and not (denied.batch_id = $1::bigint and denied.source_id = any($2::text[]))
  ),
  stored as (
    select applied.source_id, applied.contact_id, channel.scope, channel.kind,
      crm_private.channel_key(channel.kind, channel.value) as channel_key,
      false as is_retired, channel.is_eligible, channel.denial
    from applied
    join public.contact_outreach_eligibility channel using (contact_id)
    union all
    select applied.source_id, applied.contact_id, 'direct', entry.kind, entry.channel_key, true, null, null
    from applied
    join entry using (contact_id)
    where entry.retired_at < applied.applied_at
    union all
    select applied.source_id, applied.contact_id, 'shared', entry.kind, entry.channel_key, true, null, null
    from applied
    join link using (contact_id)
    join entry on entry.company_id = link.company_id
    where entry.retired_at < applied.applied_at
  )
  select
    stored.source_id as "sourceId",
    stored.scope,
    stored.kind || ':' || stored.channel_key as channel,
    stored.is_retired as "isRetired",
    stored.is_eligible as "isEligible",
    stored.denial,
    stored.contact_id in (select contact_id from restricted) as "isContactRestricted",
    (stored.kind, stored.channel_key) in (select kind, channel_key from restricted_channel) as "isChannelRestricted"
  from stored`;

const listKeys = (email: string | null, phone: string | null) => [
  ...(email === null ? [] : [`email:${email}`]),
  ...(phone === null ? [] : [`phone:${phone}`]),
];

const listDirect = ({ values }: AppliedRow) =>
  listKeys(values.directEmail, values.directPhone);

const expectDenial = (
  { scope, isContactRestricted }: StoredChannel,
  isChannelRestricted: boolean,
): Denial | null => {
  if (scope === "shared" && isChannelRestricted) return "channel_restricted";
  if (isContactRestricted) return "contact_restricted";
  return isChannelRestricted ? "channel_restricted" : null;
};

/**
 * Returns the source IDs whose outreach eligibility differs from the workbook. Each workbook channel must be
 * reachable unless it was retired before the import, and each reachable channel must be denied exactly when a
 * workbook flag or another CRM restriction covers its contact, its address or its practice.
 */
export const findEligibilityMismatches = async (
  connection: Connection,
  batchId: string,
  rows: readonly AppliedRow[],
): Promise<ReadonlySet<string>> => {
  const suppressed = rows.filter(({ values }) => values.doNotContact === true);
  const { rows: stored } = await connection.query(STORED_CHANNELS, [
    batchId,
    suppressed.map(({ sourceId }) => sourceId),
  ]);
  const channelsById = Map.groupBy(
    stored as StoredChannel[],
    ({ sourceId }) => sourceId,
  );
  const rowsByPractice = Map.groupBy(rows, ({ practice }) => practice);

  const listShared = ({ practice }: AppliedRow) =>
    practice === null
      ? []
      : (rowsByPractice.get(practice) ?? []).flatMap(({ values }) =>
          listKeys(values.practiceEmail, values.practicePhone),
        );
  const restrictedKeys = new Set(
    suppressed.flatMap((row) => [...listDirect(row), ...listShared(row)]),
  );

  const isMatch = (row: AppliedRow) => {
    const channels = channelsById.get(row.sourceId) ?? [];
    const isStored = (scope: StoredChannel["scope"], key: string) =>
      channels.some((item) => item.scope === scope && item.channel === key);
    return (
      listDirect(row).every((key) => isStored("direct", key)) &&
      listShared(row).every((key) => isStored("shared", key)) &&
      channels
        .filter(({ isRetired }) => !isRetired)
        .every((item) => {
          const denial = expectDenial(
            item,
            item.isChannelRestricted || restrictedKeys.has(item.channel),
          );
          return (
            item.denial === denial && item.isEligible === (denial === null)
          );
        })
    );
  };

  return new Set(
    rows.filter((row) => !isMatch(row)).map(({ sourceId }) => sourceId),
  );
};
