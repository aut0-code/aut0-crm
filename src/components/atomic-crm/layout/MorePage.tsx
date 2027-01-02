import {
  Building2,
  ChevronRight,
  Handshake,
  Link2,
  ListTodo,
  LogOut,
  type LucideIcon,
  Send,
  Settings,
  User,
} from "lucide-react";
import { useGetIdentity, useGetList, useLogout, useTranslate } from "ra-core";
import type { ReactNode } from "react";
import { Link } from "react-router";

import { CampaignListMobile } from "../campaigns/CampaignList";
import { CLOSED_STAGES } from "../deals/stages";
import { useConfigurationContext } from "../root/ConfigurationContext";
import { GoogleConnectionsPageMobile } from "../settings/GoogleConnectionsPage";
import { ProfilePage } from "../settings/ProfilePage";
import { SettingsPageMobile } from "../settings/SettingsPageMobile";
import { isDone, isDueToday, isOverdue } from "../tasks/tasksPredicate";
import { useOpenTasks } from "../tasks/useFollowUps";
import type { Company, CompanyType, Deal } from "../types";
import MobileHeader from "./MobileHeader";

const EMPTY_LINE = "";
const NO_LINE = null;
type Subtitle = string | typeof NO_LINE;

type RowContent = {
  Icon: LucideIcon;
  label: string;
  subtitle: Subtitle;
};

const useFollowUpCounts = (): Subtitle => {
  const translate = useTranslate();
  const {
    identity,
    isPending: isIdentityPending,
    isError: isIdentityError,
  } = useGetIdentity();
  const { data, isError } = useOpenTasks();

  // A failed refresh keeps the cached identity.
  if (isError || isIdentityError || (!isIdentityPending && !identity))
    return NO_LINE;
  if (!data) return EMPTY_LINE;
  const dueDates = data
    .filter((task) => !isDone(task))
    .map((task) => task.due_date);
  return translate("crm.layout.more_page.follow_ups_count", {
    overdue: dueDates.filter(isOverdue).length,
    today: dueDates.filter(isDueToday).length,
  });
};

const useCompanyTypeTotal = (type: CompanyType) =>
  useGetList<Company>("companies", {
    pagination: { page: 1, perPage: 1 },
    filter: { "company_type@eq": type },
  });

const useCompanyCounts = (): Subtitle => {
  const translate = useTranslate();
  const providers = useCompanyTypeTotal("provider");
  const rcmCompanies = useCompanyTypeTotal("rcm");

  if (providers.isError || rcmCompanies.isError) return NO_LINE;
  if (providers.total === undefined || rcmCompanies.total === undefined)
    return EMPTY_LINE;
  return [
    translate("crm.layout.more_page.providers_count", {
      smart_count: providers.total,
    }),
    translate("crm.layout.more_page.rcm_companies_count", {
      smart_count: rcmCompanies.total,
    }),
  ].join(", ");
};

const useOpenDealCount = (): Subtitle => {
  const translate = useTranslate();
  const { dealStages } = useConfigurationContext();
  const openStages = dealStages
    .map(({ value }) => value)
    .filter((stage) => !CLOSED_STAGES.includes(stage));
  const { total, isError } = useGetList<Deal>("deals", {
    pagination: { page: 1, perPage: 1 },
    filter: {
      "archived_at@is": null,
      "stage@in": `(${openStages.join(",")})`,
    },
  });

  if (isError) return NO_LINE;
  if (total === undefined) return EMPTY_LINE;
  return translate("crm.layout.more_page.deals_count", { smart_count: total });
};

const useFullName = (): Subtitle => {
  const { data: identity, isPending } = useGetIdentity();
  return isPending ? EMPTY_LINE : (identity?.fullName ?? NO_LINE);
};

export const MorePage = () => {
  const translate = useTranslate();
  const logout = useLogout();
  const followUpCounts = useFollowUpCounts();
  const companyCounts = useCompanyCounts();
  const openDealCount = useOpenDealCount();
  const fullName = useFullName();

  return (
    <>
      <MobileHeader hasSearch={false}>
        <h1 className="text-[21px] font-semibold tracking-[-0.01em]">
          {translate("crm.layout.more")}
        </h1>
      </MobileHeader>
      <main
        id="main-content"
        className="flex flex-col gap-4 px-4 pt-20 pb-24 text-[15px] leading-[1.45] text-foreground"
      >
        <Card>
          <LinkRow
            to="/tasks"
            Icon={ListTodo}
            label={translate("crm.layout.more_page.follow_ups")}
            subtitle={followUpCounts}
          />
          <LinkRow
            to="/companies"
            Icon={Building2}
            label={translate("resources.companies.name", { smart_count: 2 })}
            subtitle={companyCounts}
          />
          <LinkRow
            to="/deals"
            Icon={Handshake}
            label={translate("resources.deals.name", { smart_count: 2 })}
            subtitle={openDealCount}
          />
          <LinkRow
            to={CampaignListMobile.path}
            Icon={Send}
            label={translate("crm.campaigns.title")}
            subtitle={NO_LINE}
          />
        </Card>
        <Card>
          <LinkRow
            to={ProfilePage.path}
            Icon={User}
            label={translate("crm.profile.title")}
            subtitle={fullName}
          />
          <LinkRow
            to={SettingsPageMobile.path}
            Icon={Settings}
            label={translate("crm.settings.title")}
            subtitle={translate("crm.layout.more_page.settings_hint")}
          />
          <li>
            <button
              type="button"
              className={ROW_CLASS}
              onClick={() => logout({}, undefined, false)}
            >
              <RowLayout
                Icon={LogOut}
                label={translate("crm.layout.more_page.sign_out")}
                subtitle={translate("crm.layout.more_page.sign_out_hint")}
              />
            </button>
          </li>
        </Card>
        <Card>
          <LinkRow
            to={GoogleConnectionsPageMobile.path}
            Icon={Link2}
            label={translate("crm.settings.sections.google_connections")}
            subtitle={translate("crm.google_connections.services_hint")}
          />
        </Card>
      </main>
    </>
  );
};

MorePage.path = "/more";

const Card = ({ children }: { children: ReactNode }) => (
  <ul className="overflow-hidden rounded-[12px] border border-border bg-card">
    {children}
  </ul>
);

const ROW_CLASS =
  "flex min-h-15 w-full items-center gap-3.5 border-b border-border px-4 text-left no-underline";

const LinkRow = ({ to, ...content }: RowContent & { to: string }) => (
  <li>
    <Link to={to} className={ROW_CLASS}>
      <RowLayout {...content} />
    </Link>
  </li>
);

const RowLayout = ({ Icon, label, subtitle }: RowContent) => (
  <>
    <Icon
      aria-hidden
      className="size-[21px] shrink-0 stroke-[1.75] text-link"
    />
    <span className="flex min-w-0 flex-1 flex-col gap-px wrap-anywhere">
      <span className="font-medium">{label}</span>
      {subtitle !== NO_LINE && (
        <span className="min-h-lh text-[13.5px] text-muted-foreground">
          {subtitle}
        </span>
      )}
    </span>
    <ChevronRight
      aria-hidden
      className="size-[18px] shrink-0 stroke-[1.75] text-muted-foreground"
    />
  </>
);
