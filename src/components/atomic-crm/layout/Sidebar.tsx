import { useQuery } from "@tanstack/react-query";
import {
  Building2,
  Handshake,
  Inbox,
  type LucideIcon,
  Stethoscope,
  Sun,
} from "lucide-react";
import { useTranslate } from "ra-core";
import { Link, matchPath, useLocation } from "react-router";
import { cn } from "@/lib/utils";

import {
  isSupabaseBackend,
  useRejectExpiredSession,
} from "../companies/useAccountLinks";
import { ApprovalQueue } from "../dashboard/ApprovalQueue";
import {
  fetchPendingApprovalCount,
  formatApprovalCount,
  PENDING_APPROVAL_COUNT_QUERY_KEY,
} from "../providers/supabase/approval-queue";
import { useConfigurationContext } from "../root/ConfigurationContext";
import { defaultTitle } from "../root/defaultConfiguration";
import { PersonCard } from "./PersonCard";
import { SideSectionSlot } from "./side-section";

type Section = {
  to: string;
  pattern: string;
  label: string;
  Icon: LucideIcon;
};

const SECTIONS: Section[] = [
  { to: "/", pattern: "/", label: "crm.layout.nav.today", Icon: Sun },
  {
    to: ApprovalQueue.path,
    pattern: `${ApprovalQueue.path}/*`,
    label: "crm.layout.nav.approvals",
    Icon: Inbox,
  },
  {
    to: "/contacts",
    pattern: "/contacts/*",
    label: "resources.contacts.name",
    Icon: Stethoscope,
  },
  {
    to: "/companies",
    pattern: "/companies/*",
    label: "resources.companies.name",
    Icon: Building2,
  },
  {
    to: "/deals",
    pattern: "/deals/*",
    label: "resources.deals.name",
    Icon: Handshake,
  },
];

const useApprovalBadge = () => {
  const rejectExpiredSession = useRejectExpiredSession();
  const { data, isError } = useQuery({
    queryKey: PENDING_APPROVAL_COUNT_QUERY_KEY,
    queryFn: () => fetchPendingApprovalCount().catch(rejectExpiredSession),
    enabled: isSupabaseBackend(),
    retry: false,
    meta: { persist: false },
  });
  return isError ? null : formatApprovalCount(data);
};

export const Sidebar = () => {
  const translate = useTranslate();
  const approvalBadge = useApprovalBadge();
  const { darkModeLogo, title } = useConfigurationContext();

  return (
    <aside
      data-region="sidebar"
      className="sticky top-0 flex h-dvh flex-[1_0_232px] flex-col gap-[18px] overflow-y-auto bg-sidebar-gradient px-3.5 pt-[22px] pb-3.5 leading-[1.45] text-white"
    >
      <Link
        to="/"
        aria-label={title}
        className="flex shrink-0 items-end gap-[9px] px-2.5 pb-2 no-underline"
      >
        <img
          src={darkModeLogo}
          alt={title}
          className="h-7 w-18 shrink-0 object-contain"
        />
        <span className="min-w-0 pb-px text-[15px] leading-none font-medium wrap-anywhere text-sidebar-nav-highlight">
          {title === defaultTitle ? "CRM" : title}
        </span>
      </Link>
      <nav
        aria-label={translate("crm.layout.nav.label")}
        className="flex shrink-0 flex-col gap-[3px]"
      >
        {SECTIONS.map((section) => (
          <SectionLink
            key={section.to}
            {...section}
            badge={section.to === ApprovalQueue.path ? approvalBadge : null}
          />
        ))}
      </nav>
      <SideSectionSlot />
      <PersonCard />
    </aside>
  );
};

const SectionLink = ({
  to,
  pattern,
  label,
  Icon,
  badge,
}: Section & { badge: string | null }) => {
  const translate = useTranslate();
  const isActive = matchPath(pattern, useLocation().pathname) !== null;

  return (
    <Link
      to={to}
      aria-current={isActive ? "page" : undefined}
      className={cn(
        "flex h-11 items-center gap-[11px] rounded-lg px-3 text-[15px] no-underline",
        isActive
          ? "bg-sidebar-nav-active font-semibold"
          : "text-sidebar-nav-foreground",
      )}
    >
      <Icon
        aria-hidden
        className={cn(
          "size-[19px] shrink-0 stroke-[1.75]",
          isActive ? "text-sidebar-nav-highlight" : "text-sidebar-nav-icon",
        )}
      />
      <span className="flex-1">{translate(label, { smart_count: 2 })}</span>
      {badge && (
        <span className="inline-flex h-[22px] min-w-[22px] items-center justify-center rounded-full bg-sidebar-badge-bg px-1.5 text-[12.5px] font-semibold text-sidebar-badge-fg">
          {badge}
        </span>
      )}
    </Link>
  );
};
