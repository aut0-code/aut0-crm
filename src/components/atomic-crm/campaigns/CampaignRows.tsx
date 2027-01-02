import type { ReactNode } from "react";
import { Link } from "react-router";

import { cn } from "@/lib/utils";

import { StatusChip, type ChipMeaning } from "../misc/redesign/StatusChip";
import { TableShell } from "../misc/redesign/TableShell";
import type {
  CampaignStatus,
  CampaignSummary,
} from "../providers/supabase/campaigns";
import { useTranslateCampaigns } from "./useTranslateCampaigns";

const STATUS_MEANINGS: Record<CampaignStatus, ChipMeaning> = {
  draft: "draft",
  needs_approval: "pending",
  approved: "approved",
  running: "running",
  paused: "paused",
  finished: "approved",
  rejected: "rejected",
};

const COLUMNS = [
  { id: "campaign", width: "30%" },
  { id: "status", width: "15%" },
  { id: "sent", width: "19%" },
  { id: "replies", width: "12%" },
  { id: "meetings", width: "10%" },
  { id: "prepared_by", width: "14%" },
];

const NARROW_COLUMNS = cn(
  "max-[1439px]:[&_thead_th:nth-child(2)]:w-[156px]!",
  "max-xl:[&_:is(th,td):is(:nth-child(4),:nth-child(5))]:hidden",
  "max-lg:[&_thead_th:nth-child(6)]:w-[112px]!",
);

export const CampaignTable = ({
  campaigns,
}: {
  campaigns: CampaignSummary[];
}) => {
  const translate = useTranslateCampaigns();
  return (
    <TableShell
      label={translate("title")}
      className={NARROW_COLUMNS}
      columns={COLUMNS.map((column) => ({
        ...column,
        header: translate(`columns.${column.id}`),
      }))}
    >
      {campaigns.map((campaign) => (
        <tr key={campaign.id}>
          <th scope="row">
            <Link
              to={`/campaigns/${campaign.id}`}
              className="text-inherit no-underline"
            >
              <CampaignName campaign={campaign} />
            </Link>
          </th>
          <td>
            <CampaignStatusChip status={campaign.status} />
          </td>
          <td>
            <SentProgress campaign={campaign} />
          </td>
          <td>
            <RepliesCount campaign={campaign} />
          </td>
          <td>{campaign.meetingsCount}</td>
          <td className="wrap-anywhere">{campaign.preparedBy}</td>
        </tr>
      ))}
    </TableShell>
  );
};

export const CampaignCards = ({
  campaigns,
}: {
  campaigns: CampaignSummary[];
}) => {
  const translate = useTranslateCampaigns();
  return (
    <ul aria-label={translate("title")} className="flex flex-col gap-3">
      {campaigns.map((campaign) => (
        <li key={campaign.id}>
          <Link
            to={`/campaigns/${campaign.id}`}
            className="flex flex-col items-start gap-3 rounded-xl border bg-card p-4 text-[14.5px] leading-[1.45] text-card-foreground no-underline hover:bg-panel"
          >
            <CampaignName campaign={campaign} />
            <CampaignStatusChip status={campaign.status} />
            <div className="w-full">
              <SentProgress campaign={campaign} />
            </div>
            {campaign.repliesCount !== null && (
              <CardFact label={translate("columns.replies")}>
                <RepliesCount campaign={campaign} />
              </CardFact>
            )}
            {campaign.meetingsCount !== null && (
              <CardFact label={translate("columns.meetings")}>
                {campaign.meetingsCount}
              </CardFact>
            )}
            <CardFact label={translate("columns.prepared_by")}>
              {campaign.preparedBy}
            </CardFact>
          </Link>
        </li>
      ))}
    </ul>
  );
};

const CardFact = ({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) => (
  <div className="flex w-full justify-between gap-3">
    <span className="text-muted-foreground">{label}</span>
    <span className="min-w-0 text-right">{children}</span>
  </div>
);

const CampaignName = ({
  campaign: { name, goal },
}: {
  campaign: CampaignSummary;
}) => (
  <span className="flex min-w-0 flex-col gap-px wrap-anywhere">
    <span className="font-medium text-foreground">{name}</span>
    {goal && (
      <span className="line-clamp-2 text-[13.5px] text-muted-foreground">
        {goal}
      </span>
    )}
  </span>
);

const CampaignStatusChip = ({ status }: { status: CampaignStatus }) => {
  const translate = useTranslateCampaigns();
  return (
    <StatusChip
      meaning={STATUS_MEANINGS[status]}
      label={translate(`statuses.${status}`)}
    />
  );
};

const SentProgress = ({
  campaign: { sentCount, messageCount },
}: {
  campaign: CampaignSummary;
}) => {
  const translate = useTranslateCampaigns();
  if (sentCount === null) {
    return (
      <span className="text-muted-foreground">{translate("not_started")}</span>
    );
  }
  const percent = messageCount === 0 ? 0 : (sentCount / messageCount) * 100;
  return (
    <span className="flex flex-col gap-[7px]">
      <span className="text-[14px]">
        {translate("sent_count", { sent: sentCount, total: messageCount })}
      </span>
      <span aria-hidden className="block h-1.5 rounded-[3px] bg-track">
        <span
          className="block h-1.5 rounded-[3px] bg-brand"
          style={{ width: `${percent}%` }}
        />
      </span>
    </span>
  );
};

const RepliesCount = ({
  campaign: { repliesCount, peopleCount },
}: {
  campaign: CampaignSummary;
}) => {
  const translate = useTranslateCampaigns();
  return (
    repliesCount !== null &&
    translate("replies_count", { replies: repliesCount, total: peopleCount })
  );
};
