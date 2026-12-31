import { ListPagination } from "@/components/admin/list-pagination";
import { ReferenceManyField } from "@/components/admin/reference-many-field";
import { SortButton } from "@/components/admin/sort-button";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { UserPlus } from "lucide-react";
import {
  RecordContextProvider,
  ShowBase,
  type ShowBaseProps,
  useListContext,
  useLocaleState,
  useRecordContext,
  useShowContext,
  useTranslate,
} from "ra-core";
import {
  Link,
  Link as RouterLink,
  useLocation,
  useMatch,
  useNavigate,
} from "react-router";

import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";
import { ActivityLog } from "../activity/ActivityLog";
import { Avatar } from "../contacts/Avatar";
import { TagsList } from "../contacts/TagsList";
import { findDealLabel, formatDealCategories } from "../deals/dealUtils";
import { MobileContent } from "../layout/MobileContent";
import MobileHeader from "../layout/MobileHeader";
import { TopbarBreadcrumb } from "../layout/Topbar";
import { MobileBackButton } from "../misc/MobileBackButton";
import { formatRelativeDate } from "../misc/RelativeDate";
import { Status } from "../misc/Status";
import { useConfigurationContext } from "../root/ConfigurationContext";
import type { Company, Deal } from "../types";
import { AccountLinks } from "./AccountLinks";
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
import { CompanyAvatar } from "./CompanyAvatar";
import { CompanyContactsMobile } from "./CompanyContactsMobile";
import {
  CompanyRoster,
  CompanyRosterStatus,
  MembershipRole,
} from "./CompanyRoster";
import { ACTIVE_DEALS_FILTER, useCompanyDeals } from "./useCompanyDeals";
import { useCompanyRoster, type RosterContact } from "./useCompanyRoster";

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
  if (isPending || !record) return null;

  return (
    <>
      <MobileHeader>
        <MobileBackButton />
        <div className="flex flex-1">
          <Link to="/companies">
            <h1 className="text-xl font-semibold">
              {translate("resources.companies.forcedCaseName")}
            </h1>
          </Link>
        </div>
      </MobileHeader>

      <MobileContent>
        <div className="mb-6">
          <div className="flex items-center mb-4">
            <CompanyAvatar />
            <div className="mx-3 flex-1">
              <h2 className="text-2xl font-bold">{record.name}</h2>
            </div>
          </div>
        </div>
        <CompanyInfo record={record} />
        <CompanyContactsMobile record={record} />
        <div className="mb-6 empty:hidden">
          <AccountLinks companyId={record.id} />
        </div>
        <AddressInfo record={record} />
        <ContextInfo record={record} />
        <AdditionalInfo record={record} />
      </MobileContent>
    </>
  );
};

const CompanyShowContent = () => {
  const translate = useTranslate();
  const { record, isPending } = useShowContext<Company>();
  const { data: roster } = useCompanyRoster(record?.id);
  const { total: activeDealCount } = useCompanyDeals(record?.id);
  const navigate = useNavigate();

  // Get tab from URL or default to "activity"
  const tabMatch = useMatch("/companies/:id/show/:tab");
  const currentTab = tabMatch?.params?.tab || "activity";

  const handleTabChange = (value: string) => {
    if (value === currentTab) return;
    if (value === "activity") {
      navigate(`/companies/${record?.id}/show`);
      return;
    }
    navigate(`/companies/${record?.id}/show/${value}`);
  };

  if (isPending || !record) return null;

  const contactCount = roster?.length ?? record.nb_contacts ?? 0;
  const dealCount = activeDealCount ?? record.nb_deals ?? 0;

  return (
    <div className="mt-2 flex flex-wrap items-start gap-6 pb-2">
      <TopbarBreadcrumb
        links={[
          {
            to: "/companies",
            label: translate("resources.companies.name", { smart_count: 2 }),
          },
        ]}
        current={record.name}
      />
      <div className="flex min-w-0 flex-[3_1_520px] flex-col gap-6">
        <Card>
          <CardContent>
            <div className="flex mb-3">
              <CompanyAvatar />
              <h1 className="text-xl font-semibold ml-2 flex-1">
                {record.name}
              </h1>
            </div>
            <Tabs value={currentTab} onValueChange={handleTabChange}>
              <TabsList className="grid w-full grid-cols-3">
                <TabsTrigger value="activity">
                  {translate("crm.common.activity")}
                </TabsTrigger>
                <TabsTrigger value="contacts">
                  {contactCount === 0
                    ? translate("resources.companies.no_contacts")
                    : translate("resources.companies.nb_contacts", {
                        smart_count: contactCount,
                      })}
                </TabsTrigger>
                {dealCount > 0 ? (
                  <TabsTrigger value="deals">
                    {translate("resources.companies.nb_deals", {
                      smart_count: dealCount,
                    })}
                  </TabsTrigger>
                ) : null}
              </TabsList>
              <TabsContent value="activity" className="pt-2">
                <ActivityLog companyId={record.id} context="company" />
              </TabsContent>
              <TabsContent value="contacts">
                <CompanyRoster companyId={record.id}>
                  <div className="flex flex-col gap-4">
                    <div className="flex flex-row justify-end space-x-2 mt-1">
                      {contactCount > 0 && (
                        <SortButton
                          fields={["last_name", "first_name", "last_seen"]}
                        />
                      )}
                      <CreateRelatedContactButton />
                    </div>
                    <div>
                      <CompanyRosterStatus />
                      <ContactsIterator />
                    </div>
                  </div>
                </CompanyRoster>
              </TabsContent>
              <TabsContent value="deals">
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
                  pagination={
                    dealCount > DEALS_PER_PAGE ? <ListPagination /> : null
                  }
                >
                  <DealsIterator />
                </ReferenceManyField>
              </TabsContent>
            </Tabs>
          </CardContent>
        </Card>
        <AccountLinks companyId={record.id} />
      </div>
      {currentTab === "activity" ? (
        <CompanyRightColumn record={record} />
      ) : (
        <CompanyAside />
      )}
    </div>
  );
};

const ContactsIterator = () => {
  const translate = useTranslate();
  const [locale = "en"] = useLocaleState();
  const location = useLocation();
  const { data: contacts } = useListContext<RosterContact>();

  if (!contacts) return null;

  return (
    <div className="pt-0">
      {contacts.map((contact) => (
        <RecordContextProvider key={contact.id} value={contact}>
          <div className="p-0 text-sm">
            <RouterLink
              to={`/contacts/${contact.id}/show`}
              state={{ from: location.pathname }}
              className="flex items-center justify-between hover:bg-muted py-2 transition-colors"
            >
              <div className="mr-4">
                <Avatar />
              </div>
              <div className="flex-1 min-w-0">
                <div className="font-medium">
                  {`${contact.first_name} ${contact.last_name}`}
                </div>
                <div className="text-sm text-muted-foreground">
                  {contact.title}
                  {contact.nb_tasks
                    ? ` - ${translate("crm.common.task_count", {
                        smart_count: contact.nb_tasks ?? 0,
                      })}`
                    : ""}
                  &nbsp; &nbsp;
                  <TagsList />
                </div>
                <MembershipRole contact={contact} />
              </div>
              {contact.last_seen && (
                <div className="text-right">
                  <div className="text-sm text-muted-foreground">
                    {translate("crm.common.last_activity_with_date", {
                      date: formatRelativeDate(contact.last_seen, locale),
                    })}{" "}
                    <Status status={contact.status} />
                  </div>
                </div>
              )}
            </RouterLink>
          </div>
        </RecordContextProvider>
      ))}
    </div>
  );
};

const CreateRelatedContactButton = () => {
  const translate = useTranslate();
  const company = useRecordContext<Company>();
  return (
    <RouterLink
      to="/contacts/create"
      state={company ? { record: { company_id: company.id } } : undefined}
      className={cn(
        buttonVariants({ variant: "outline", size: "sm" }),
        "h-9 flex items-center gap-2",
      )}
    >
      <UserPlus className="h-4 w-4" />
      {translate("resources.contacts.action.add")}
    </RouterLink>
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
            <RouterLink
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
            </RouterLink>
          </div>
        ))}
      </div>
    </div>
  );
};
