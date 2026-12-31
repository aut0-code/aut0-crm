import { useListContext, useTranslate } from "ra-core";

import { SegmentedControl } from "../misc/redesign/SegmentedControl";

const COHORTS = ["all", "priority"] as const;
type Cohort = (typeof COHORTS)[number];

const useCohort = () => {
  const { filterValues, displayedFilters, setFilters } = useListContext();
  const { prospect_cohort, ...otherFilters } = filterValues ?? {};
  const cohort: Cohort = prospect_cohort === "priority" ? "priority" : "all";
  const setCohort = (next: Cohort) =>
    setFilters(
      next === "priority"
        ? { ...otherFilters, prospect_cohort: next }
        : otherFilters,
      displayedFilters,
    );
  return { cohort, setCohort };
};

export const ProspectCohortSwitch = ({
  size,
}: {
  size?: "default" | "phone";
}) => {
  const translate = useTranslate();
  const { cohort, setCohort } = useCohort();

  return (
    <SegmentedControl
      aria-label={translate("resources.contacts.prospects.cohort")}
      options={COHORTS.map((value) => ({
        value,
        label: translate(`resources.contacts.prospects.${value}`),
      }))}
      value={cohort}
      onChange={setCohort}
      size={size}
    />
  );
};

export const ProspectCount = ({ className }: { className?: string }) => {
  const translate = useTranslate();
  const { total, error, isPending, isPlaceholderData } = useListContext();
  const isCounted = !isPending && !isPlaceholderData && !error && total != null;

  return (
    <div aria-live="polite" className={className}>
      {isCounted &&
        translate("resources.contacts.prospects.count", { smart_count: total })}
    </div>
  );
};
