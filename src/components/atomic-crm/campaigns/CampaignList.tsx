import { useQuery } from "@tanstack/react-query";
import { ListFilter, Plus, RotateCcw, Send } from "lucide-react";
import { useTranslate } from "ra-core";
import { useRef, useState, type ReactNode, type RefObject } from "react";
import { Link } from "react-router";

import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import {
  isSupabaseBackend,
  useRejectExpiredSession,
} from "../companies/useAccountLinks";
import { MobileContent } from "../layout/MobileContent";
import MobileHeader from "../layout/MobileHeader";
import { MobileTitle } from "../misc/MobileTitle";
import { AlertBanner, EmptyState, ListSkeleton } from "../misc/redesign";
import { PageTitle } from "../misc/redesign/PageTitle";
import { SegmentedControl } from "../misc/redesign/SegmentedControl";
import {
  CAMPAIGN_LIST_LIMIT,
  fetchCampaignSummaries,
  type CampaignStatus,
  type CampaignSummary,
} from "../providers/supabase/campaigns";
import { PRIVATE_QUERY_OPTIONS } from "../settings/GoogleConnections";
import { CampaignCards, CampaignTable } from "./CampaignRows";
import { useTranslateCampaigns } from "./useTranslateCampaigns";

const PAGE_PATH = "/campaigns";

const TAB_STATUSES = {
  all: undefined,
  running: ["running", "paused"],
  needs_approval: ["needs_approval"],
  drafts: ["draft"],
  finished: ["finished"],
} satisfies Record<string, CampaignStatus[] | undefined>;

type CampaignListTab = keyof typeof TAB_STATUSES;

const TABS = Object.keys(TAB_STATUSES) as CampaignListTab[];

const useCampaigns = (tab: CampaignListTab) => {
  const rejectExpiredSession = useRejectExpiredSession();
  return useQuery({
    ...PRIVATE_QUERY_OPTIONS,
    queryKey: ["campaigns", "list", tab],
    queryFn: () =>
      fetchCampaignSummaries({ statuses: TAB_STATUSES[tab] }).catch(
        rejectExpiredSession,
      ),
  });
};

export const CampaignList = () => {
  const translate = useTranslateCampaigns();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const newCampaign = (
    <Link to={`${PAGE_PATH}/create`} className={cn(buttonVariants())}>
      <Plus />
      {translate("new")}
    </Link>
  );

  return (
    <div className="flex flex-col gap-6">
      <PageTitle
        title={translate("title")}
        subtitle={translate("subtitle")}
        headingRef={headingRef}
        actions={isSupabaseBackend() && newCampaign}
      />
      <Campaigns
        headingRef={headingRef}
        newCampaign={newCampaign}
        renderRows={(campaigns) => <CampaignTable campaigns={campaigns} />}
      />
    </div>
  );
};

CampaignList.path = PAGE_PATH;

export const CampaignListMobile = () => {
  const translate = useTranslateCampaigns();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [isNoticeShown, setIsNoticeShown] = useState(false);
  const newCampaign = (
    <Button type="button" onClick={() => setIsNoticeShown(true)}>
      <Plus />
      {translate("new")}
    </Button>
  );

  return (
    <>
      <MobileHeader>
        <div className="flex min-w-0 flex-1">
          <MobileTitle headingRef={headingRef}>
            {translate("title")}
          </MobileTitle>
        </div>
      </MobileHeader>
      <MobileContent>
        <div className="flex flex-col gap-4">
          <p className="text-[15px] leading-[1.45] text-foreground-soft">
            {translate("subtitle")}
          </p>
          {isSupabaseBackend() && (
            <div className="flex flex-col items-start gap-2">
              {newCampaign}
              <p
                role="status"
                className="text-[15px] leading-[1.45] text-foreground-soft empty:hidden"
              >
                {isNoticeShown && translate("wide_screen")}
              </p>
            </div>
          )}
          <Campaigns
            headingRef={headingRef}
            renderRows={(campaigns) => <CampaignCards campaigns={campaigns} />}
          />
        </div>
      </MobileContent>
    </>
  );
};

CampaignListMobile.path = PAGE_PATH;

type CampaignsProps = {
  headingRef: RefObject<HTMLHeadingElement | null>;
  newCampaign?: ReactNode;
  renderRows: (campaigns: CampaignSummary[]) => ReactNode;
};

const Campaigns = (props: CampaignsProps) => {
  const translate = useTranslateCampaigns();
  const [tab, setTab] = useState<CampaignListTab>("all");

  if (!isSupabaseBackend()) {
    return (
      <p className="text-[15px] leading-[1.45] text-muted-foreground">
        {translate("off")}
      </p>
    );
  }

  return (
    <>
      <SegmentedControl
        aria-label={translate("tabs_label")}
        className="flex-wrap self-start"
        options={TABS.map((value) => ({
          value,
          label: translate(`tabs.${value}`),
        }))}
        value={tab}
        onChange={setTab}
      />
      <CampaignResults {...props} tab={tab} onShowAll={() => setTab("all")} />
    </>
  );
};

const CampaignResults = ({
  tab,
  onShowAll,
  headingRef,
  newCampaign,
  renderRows,
}: CampaignsProps & { tab: CampaignListTab; onShowAll: () => void }) => {
  const translate = useTranslateCampaigns();
  const translateMessage = useTranslate();
  const { data, error, isFetching, refetch } = useCampaigns(tab);
  // The pressed button is about to go away, which would lose the keyboard focus.
  const focusHeading = () => headingRef.current?.focus();

  if (error && !isFetching) {
    return (
      <AlertBanner
        tone="error"
        action={
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              focusHeading();
              refetch();
            }}
          >
            <RotateCcw />
            {translateMessage("crm.common.retry")}
          </Button>
        }
      >
        {translate("load_error")}
      </AlertBanner>
    );
  }
  if (error || !data) return <ListSkeleton aria-label={translate("loading")} />;
  if (data.length === 0) {
    return tab === "all" ? (
      <EmptyState
        icon={Send}
        title={translate("empty.title")}
        description={translate("empty.description")}
        actions={newCampaign}
      />
    ) : (
      <EmptyState
        icon={ListFilter}
        title={translate("no_match.title")}
        description={translate("no_match.description")}
        actions={
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              focusHeading();
              onShowAll();
            }}
          >
            {translate("no_match.show_all")}
          </Button>
        }
      />
    );
  }
  return (
    <>
      {renderRows(data)}
      {data.length === CAMPAIGN_LIST_LIMIT && (
        <p className="text-sm text-muted-foreground">
          {translate("limit", { limit: CAMPAIGN_LIST_LIMIT })}
        </p>
      )}
    </>
  );
};
