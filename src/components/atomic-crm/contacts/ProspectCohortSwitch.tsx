import { useListContext, useTranslate } from "ra-core";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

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

export const DesktopCohortSwitch = () => {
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
    />
  );
};

export const ProspectCohortSwitch = () => {
  const translate = useTranslate();
  const { total, error, isPending, isPlaceholderData } = useListContext();
  const { cohort, setCohort } = useCohort();
  const isPriority = cohort === "priority";

  return (
    <div className="flex items-center justify-between gap-4">
      <div
        role="group"
        aria-label={translate("resources.contacts.prospects.cohort")}
        className="flex gap-1"
      >
        <Button
          size="sm"
          variant={isPriority ? "outline" : "default"}
          aria-pressed={!isPriority}
          onClick={() => setCohort("all")}
        >
          {translate("resources.contacts.prospects.all")}
        </Button>
        <Button
          size="sm"
          variant={isPriority ? "default" : "outline"}
          aria-pressed={isPriority}
          onClick={() => setCohort("priority")}
        >
          {translate("resources.contacts.prospects.priority")}
        </Button>
      </div>
      <div aria-live="polite" className="text-sm text-muted-foreground">
        {isPending || isPlaceholderData ? (
          <Spinner className="size-5" />
        ) : total != null && !error ? (
          translate("resources.contacts.prospects.count", {
            smart_count: total,
          })
        ) : null}
      </div>
    </div>
  );
};
