import { endOfYesterday, startOfMonth, startOfWeek, subMonths } from "date-fns";
import {
  CheckSquare,
  Clock,
  ListTodo,
  Tag,
  TrendingUp,
  Users,
} from "lucide-react";
import {
  useGetIdentity,
  useGetList,
  useListContext,
  useTranslate,
} from "ra-core";
import type { ReactNode } from "react";
import { ToggleFilterButton } from "@/components/admin/toggle-filter-button";
import { Badge } from "@/components/ui/badge";

import { FilterCategory } from "../filters/FilterCategory";
import {
  SideFilterGroup,
  SideFilterOption,
  SideFilterTags,
  SideSection,
} from "../layout/side-section";
import { Status } from "../misc/Status";
import {
  type ConfigurationContextValue,
  useConfigurationContext,
} from "../root/ConfigurationContext";
import { defaultNoteStatuses } from "../root/defaultConfiguration";
import { ResponsiveFilters } from "../misc/ResponsiveFilters";
import { ActiveFilterButton } from "../misc/ActiveFilterButton";
import { AccountManagerFilter } from "../sales/AccountManagerInput";
import { ownedBy, UNASSIGNED } from "../sales/ownerFilters";
import {
  getSaleName,
  useOtherAccountManagers,
} from "../sales/useOtherAccountManagers";
import { getTagStyle } from "../tags/getTagStyle";
import {
  ProspectFilterSummary,
  ProspectFilters,
  ProspectSideFilters,
} from "./ProspectFilters";

const getLastActivityFilters = () => {
  const weekStart = startOfWeek(new Date()).toISOString();
  const monthStart = startOfMonth(new Date());
  const since = (date: string) => ({
    "last_seen@gte": date,
    "last_seen@lte": undefined,
  });
  const before = (date: string) => ({
    "last_seen@gte": undefined,
    "last_seen@lte": date,
  });
  return [
    {
      label: "resources.contacts.filters.today",
      value: since(endOfYesterday().toISOString()),
    },
    {
      label: "resources.contacts.filters.this_week",
      value: since(weekStart),
    },
    {
      label: "resources.contacts.filters.before_this_week",
      value: before(weekStart),
    },
    {
      label: "resources.contacts.filters.before_this_month",
      value: before(monthStart.toISOString()),
    },
    {
      label: "resources.contacts.filters.before_last_month",
      value: before(subMonths(monthStart, 1).toISOString()),
    },
  ];
};

const getDesignColorUnlessCustomized = ({
  value,
  color,
}: ConfigurationContextValue["noteStatuses"][number]) =>
  defaultNoteStatuses.some(
    (status) => status.value === value && status.color === color,
  )
    ? `var(--side-status-${value})`
    : color;

export const ContactSideFilters = () => {
  const { noteStatuses } = useConfigurationContext();
  const { identity } = useGetIdentity();
  const translate = useTranslate();
  const accountManagers = useOtherAccountManagers();

  return (
    <SideSection
      title={translate("crm.contacts.side.title")}
      label={translate("crm.contacts.side.label")}
    >
      <ProspectSideFilters />
      <SideFilterGroup
        icon={Clock}
        label={translate("crm.contacts.side.last_activity")}
      >
        {getLastActivityFilters().map(({ label, value }) => (
          <SideFilterOption
            key={label}
            label={translate(label)}
            value={value}
          />
        ))}
      </SideFilterGroup>
      <SideFilterGroup
        icon={TrendingUp}
        label={translate("resources.notes.fields.status")}
        layout="grid"
      >
        {noteStatuses.map((status) => (
          <SideFilterOption
            key={status.value}
            label={status.label}
            value={{ status: status.value }}
            dot={getDesignColorUnlessCustomized(status)}
          />
        ))}
      </SideFilterGroup>
      <SideFilterGroup
        icon={Tag}
        label={translate("resources.contacts.filters.tags")}
      >
        <SideFilterTags />
      </SideFilterGroup>
      <SideFilterGroup
        icon={ListTodo}
        label={translate("crm.contacts.side.follow_ups")}
      >
        <SideFilterOption
          label={translate("crm.contacts.side.has_open_follow_ups")}
          value={{ "nb_tasks@gt": 0 }}
        />
      </SideFilterGroup>
      <SideFilterGroup
        icon={Users}
        label={translate("resources.contacts.fields.sales_id")}
      >
        <SideFilterOption
          label={translate("crm.common.me")}
          value={ownedBy(identity?.id)}
        />
        {accountManagers.map((sale) => (
          <SideFilterOption
            key={sale.id}
            label={getSaleName(sale)}
            value={ownedBy(sale.id)}
          />
        ))}
        <SideFilterOption
          label={translate("resources.contacts.filters.unassigned")}
          value={UNASSIGNED}
        />
      </SideFilterGroup>
    </SideSection>
  );
};

const FILTERS_OUTSIDE_SHEET = ["q", "prospect_cohort"];

export const ContactListFilter = ({ summary }: { summary?: ReactNode }) => {
  const { noteStatuses } = useConfigurationContext();
  const { identity } = useGetIdentity();
  const { data } = useGetList("tags", {
    pagination: { page: 1, perPage: 10 },
    sort: { field: "name", order: "ASC" },
  });

  return (
    <ResponsiveFilters outsideFilters={FILTERS_OUTSIDE_SHEET} summary={summary}>
      <ProspectFilters />

      <FilterCategory
        label="resources.contacts.fields.last_seen"
        icon={<Clock />}
      >
        {getLastActivityFilters().map(({ label, value }) => (
          <ToggleFilterButton
            key={label}
            className="w-auto justify-between h-10"
            label={label}
            value={value}
            size="lg"
          />
        ))}
      </FilterCategory>

      <FilterCategory
        label="resources.notes.fields.status"
        icon={<TrendingUp />}
      >
        {noteStatuses.map((status) => (
          <ToggleFilterButton
            key={status.value}
            className="w-auto justify-between h-10"
            label={
              <span>
                {status.label} <Status status={status.value} />
              </span>
            }
            value={{ status: status.value }}
            size="lg"
          />
        ))}
      </FilterCategory>

      <FilterCategory label="resources.contacts.filters.tags" icon={<Tag />}>
        {data &&
          data.map((record) => (
            <ToggleFilterButton
              className="w-auto justify-between h-10"
              key={record.id}
              label={
                <Badge
                  variant="secondary"
                  className="text-black text-sm md:text-xs font-normal cursor-pointer"
                  style={getTagStyle(record?.color)}
                >
                  {record?.name}
                </Badge>
              }
              value={{ "tags@cs": `{${record.id}}` }}
              size="lg"
            />
          ))}
      </FilterCategory>

      <FilterCategory
        icon={<CheckSquare />}
        label="resources.contacts.filters.tasks"
      >
        <ToggleFilterButton
          className="w-full justify-between h-10"
          label="resources.tasks.filters.with_pending"
          value={{ "nb_tasks@gt": 0 }}
          size="lg"
        />
      </FilterCategory>

      <FilterCategory
        icon={<Users />}
        label="resources.contacts.fields.sales_id"
      >
        <ToggleFilterButton
          className="w-auto max-w-full justify-between h-10"
          label="crm.common.me"
          value={ownedBy(identity?.id)}
          size="lg"
        />
        <AccountManagerFilter
          className="w-auto max-w-full justify-between h-10"
          size="lg"
        />
        <ToggleFilterButton
          className="w-auto max-w-full justify-between h-10"
          label="resources.contacts.filters.unassigned"
          value={UNASSIGNED}
          size="lg"
        />
      </FilterCategory>
    </ResponsiveFilters>
  );
};

export const ContactListFilterSummary = () => {
  const { noteStatuses } = useConfigurationContext();
  const { identity } = useGetIdentity();
  const { data } = useGetList("tags", {
    pagination: { page: 1, perPage: 10 },
    sort: { field: "name", order: "ASC" },
  });
  const { filterValues } = useListContext();
  const accountManagers = useOtherAccountManagers();
  const hasFilters = Object.keys(filterValues || {}).some(
    (key) => !FILTERS_OUTSIDE_SHEET.includes(key),
  );

  if (!hasFilters) {
    return null;
  }

  return (
    <div className="flex flex-wrap items-start gap-2">
      <ProspectFilterSummary />
      {getLastActivityFilters().map(({ label, value }) => (
        <ActiveFilterButton key={label} label={label} value={value} />
      ))}

      {noteStatuses.map((status) => (
        <ActiveFilterButton
          key={status.value}
          label={
            <span>
              {status.label} <Status status={status.value} />
            </span>
          }
          value={{ status: status.value }}
        />
      ))}

      {data &&
        data.map((record) => (
          <ActiveFilterButton
            key={record.id}
            label={
              <Badge
                variant="secondary"
                className="text-black text-sm md:text-xs font-normal cursor-pointer"
                style={getTagStyle(record?.color)}
              >
                {record?.name}
              </Badge>
            }
            value={{ "tags@cs": `{${record.id}}` }}
          />
        ))}

      <ActiveFilterButton
        label="resources.tasks.filters.with_pending"
        value={{ "nb_tasks@gt": 0 }}
      />

      <ActiveFilterButton
        label="resources.contacts.filters.managed_by_me"
        value={ownedBy(identity?.id)}
      />
      {accountManagers.map((sale) => (
        <ActiveFilterButton
          key={sale.id}
          label={<span>{getSaleName(sale)}</span>}
          value={ownedBy(sale.id)}
        />
      ))}
      <ActiveFilterButton
        label="resources.contacts.filters.unassigned"
        value={UNASSIGNED}
      />
    </div>
  );
};
