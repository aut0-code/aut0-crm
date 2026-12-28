import { useListContext, useTranslate } from "ra-core";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

export const ProspectCohortSwitch = () => {
  const translate = useTranslate();
  const {
    filterValues,
    displayedFilters,
    setFilters,
    total,
    error,
    isPending,
    isPlaceholderData,
  } = useListContext();
  const { prospect_cohort: cohort, ...otherFilters } = filterValues ?? {};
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
          onClick={() => setFilters(otherFilters, displayedFilters)}
        >
          {translate("resources.contacts.prospects.all")}
        </Button>
        <Button
          size="sm"
          variant={isPriority ? "default" : "outline"}
          aria-pressed={isPriority}
          onClick={() =>
            setFilters(
              { ...otherFilters, prospect_cohort: "priority" },
              displayedFilters,
            )
          }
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
