import { ListPagination } from "@/components/admin/list-pagination";
import { ReferenceManyField } from "@/components/admin/reference-many-field";
import { SortButton } from "@/components/admin/sort-button";
import {
  ShowBase,
  type ShowBaseProps,
  useListContext,
  useLocaleState,
  useShowContext,
  useTranslate,
} from "ra-core";
import { Link, useMatch, useNavigate } from "react-router";

import { useIsMobile } from "@/hooks/use-mobile";
import { ActivityLog } from "../activity/ActivityLog";
import { findDealLabel, formatDealCategories } from "../deals/dealUtils";
import { MobileContent } from "../layout/MobileContent";
import MobileHeader from "../layout/MobileHeader";
import { TopbarBreadcrumb } from "../layout/Topbar";
import { MobileBackButton } from "../misc/MobileBackButton";
import { UnderlineTabs } from "../misc/redesign/UnderlineTabs";
import { formatRelativeDate } from "../misc/RelativeDate";
import { useConfigurationContext } from "../root/ConfigurationContext";
import type { Company, Deal } from "../types";
import {
  AdditionalInfo,
  AddressInfo,
  CompanyAside,
  CompanyInfo,
  CompanyRightColumn,
  ContextInfo,
  DealEstimate,
  DealFee,
} from "./CompanyAside";
import { CompanyContactsMobile } from "./CompanyContactsMobile";
import { CompanyHeader } from "./CompanyHeader";
import {
  CompanyContactsTable,
  CompanyRoster,
  CompanyRosterStatus,
} from "./CompanyRoster";
import { isSupabaseBackend } from "./useAccountLinks";
import { ACTIVE_DEALS_FILTER, useCompanyDeals } from "./useCompanyDeals";
import { useCompanyRoster } from "./useCompanyRoster";

const DEALS_PER_PAGE = 25;

export const CompanyShow = (props: ShowBaseProps = {}) => {
  const isMobile = useIsMobile();

  return (
    <ShowBase {...props}>
      {isMobile ? <CompanyShowContentMobile /> : <CompanyShowContent />}
    </ShowBase>
  );
};

const CompanyShowContentMobile = () => {
  const translate = useTranslate();
  const { record, isPending } = useShowContext<Company>();
  const currentTab = useCurrentTab();
  if (isPending || !record) return null;

  return (
    <>
      <MobileHeader>
        <MobileBackButton />
        <div className="flex flex-1">
          <Link to="/companies" className="text-xl font-semibold">
            {translate("resources.companies.forcedCaseName")}
          </Link>
        </div>
      </MobileHeader>

      <MobileContent>
        <div className="flex flex-col gap-6">
          <CompanyHeader record={record} />
          <CompanyTabs record={record} currentTab={currentTab} />
          <div>
            {currentTab === "overview" && (
              <>
                <CompanyInfo record={record} />
                {(isSupabaseBackend() || Boolean(record.nb_contacts)) && (
                  <CompanyContactsMobile record={record} />
                )}
                <AddressInfo record={record} />
                <ContextInfo record={record} />
                <AdditionalInfo record={record} />
              </>
            )}
            {currentTab === "contacts" && (
              <CompanyContactsMobile record={record} />
            )}
            {currentTab === "deals" && <CompanyDealsPanel record={record} />}
            {currentTab === "activity" && (
              <ActivityLog companyId={record.id} context="company" />
            )}
          </div>
        </div>
      </MobileContent>
    </>
  );
};

const CompanyShowContent = () => {
  const translate = useTranslate();
  const { record, isPending } = useShowContext<Company>();
  const currentTab = useCurrentTab();
  if (isPending || !record) return null;

  return (
    <div className="flex flex-col gap-6 pb-2">
      <TopbarBreadcrumb
        links={[
          {
            to: "/companies",
            label: translate("resources.companies.name", { smart_count: 2 }),
          },
        ]}
        current={record.name}
      />
      <CompanyHeader record={record} />
      <CompanyTabs record={record} currentTab={currentTab} />
      <div className="flex flex-wrap items-start gap-6">
        <div className="min-w-0 flex-[3_1_520px]">
          {(currentTab === "overview" || currentTab === "activity") && (
            <ActivityLog companyId={record.id} context="company" />
          )}
          {currentTab === "contacts" && (
            <CompanyContactsPanel record={record} />
          )}
          {currentTab === "deals" && <CompanyDealsPanel record={record} />}
        </div>
        {currentTab === "overview" ? (
          <CompanyRightColumn record={record} />
        ) : (
          <CompanyAside />
        )}
      </div>
    </div>
  );
};

const COMPANY_TABS = ["overview", "contacts", "deals", "activity"] as const;
type CompanyTab = (typeof COMPANY_TABS)[number];

const useCurrentTab = (): CompanyTab => {
  const requestedTab = useMatch("/companies/:id/show/:tab")?.params.tab;
  return COMPANY_TABS.find((tab) => tab === requestedTab) ?? "overview";
};

const useContactCount = (record: Company) => {
  const { data: roster } = useCompanyRoster(record.id);
  return roster?.length ?? record.nb_contacts ?? 0;
};

const useDealCount = (record: Company) => {
  const { total } = useCompanyDeals(record.id);
  return total ?? record.nb_deals ?? 0;
};

const CompanyTabs = ({
  record,
  currentTab,
}: {
  record: Company;
  currentTab: CompanyTab;
}) => {
  const translate = useTranslate();
  const navigate = useNavigate();
  const counts: Partial<Record<CompanyTab, number>> = {
    contacts: useContactCount(record),
    deals: useDealCount(record),
  };

  const handleChange = (tab: CompanyTab) => {
    if (tab === currentTab) return;
    const showPath = `/companies/${record.id}/show`;
    navigate(tab === "overview" ? showPath : `${showPath}/${tab}`);
  };

  return (
    <UnderlineTabs
      data-region="tabs"
      className="flex-wrap gap-y-0 max-sm:gap-x-4"
      tabs={COMPANY_TABS.map((value) => ({
        value,
        label: translate(`crm.companies.show.tabs.${value}`, {
          count: counts[value],
        }),
      }))}
      value={currentTab}
      onChange={handleChange}
    />
  );
};

const CompanyContactsPanel = ({ record }: { record: Company }) => {
  const contactCount = useContactCount(record);
  return (
    <CompanyRoster companyId={record.id}>
      <div className="flex flex-col gap-4">
        {contactCount > 0 && (
          <div className="flex justify-end">
            <SortButton fields={["last_name", "first_name", "last_seen"]} />
          </div>
        )}
        <div>
          <CompanyRosterStatus />
          <CompanyContactsTable companyName={record.name} />
        </div>
      </div>
    </CompanyRoster>
  );
};

const CompanyDealsPanel = ({ record }: { record: Company }) => {
  const translate = useTranslate();
  const dealCount = useDealCount(record);
  return (
    <ReferenceManyField
      reference="deals"
      target="company_id"
      filter={ACTIVE_DEALS_FILTER}
      perPage={DEALS_PER_PAGE}
      sort={{ field: "name", order: "ASC" }}
      empty={
        <p className="text-sm text-muted-foreground">
          {translate("crm.companies.deals.empty")}
        </p>
      }
      pagination={dealCount > DEALS_PER_PAGE ? <ListPagination /> : null}
    >
      <DealsIterator />
    </ReferenceManyField>
  );
};

const DealsIterator = () => {
  const translate = useTranslate();
  const [locale = "en"] = useLocaleState();
  const { data: deals, error, isPending } = useListContext<Deal>();
  const { dealStages, dealCategories } = useConfigurationContext();
  if (isPending || error) return null;
  return (
    <div>
      <div>
        {deals.map((deal) => (
          <div key={deal.id} className="p-0 text-sm">
            <Link
              to={`/deals/${deal.id}/show`}
              className="flex items-center justify-between hover:bg-muted py-2 px-4 transition-colors"
            >
              <div className="flex-1 min-w-0">
                <div className="font-medium">{deal.name}</div>
                <div className="text-sm text-muted-foreground">
                  {findDealLabel(dealStages, deal.stage)}
                  {deal.fee_percent != null && (
                    <>
                      , <DealFee deal={deal} />
                    </>
                  )}
                  , <DealEstimate deal={deal} />
                  {deal.categories?.length
                    ? `, ${formatDealCategories(dealCategories, deal.categories)}`
                    : ""}
                </div>
              </div>
              <div className="text-right">
                <div className="text-sm text-muted-foreground">
                  {translate("crm.common.last_activity_with_date", {
                    date: formatRelativeDate(deal.updated_at, locale),
                  })}{" "}
                </div>
              </div>
            </Link>
          </div>
        ))}
      </div>
    </div>
  );
};
