import { useListContext } from "ra-core";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  isFilterApplied,
  toggleFilter,
  useRegisterSideFilter,
  type FilterValues,
} from "./sideFilters";

export const SideFilterOption = ({
  label,
  value,
  dot,
  count,
}: {
  label: string;
  /** Filters to apply. An `undefined` entry removes that filter. */
  value: FilterValues;
  dot?: string;
  count?: number;
}) => {
  const { filterValues, setFilters } = useListContext();
  const applied = isFilterApplied(value, filterValues);
  useRegisterSideFilter({ keys: Object.keys(value), applied });

  return (
    <button
      type="button"
      aria-pressed={applied}
      onClick={() => setFilters(toggleFilter(value, filterValues))}
      className={cn(
        "flex h-7 w-full cursor-pointer items-center gap-2 rounded-[6px] border-0 pr-[10px] pl-3 text-left text-[14px] leading-[normal] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
        applied
          ? "bg-(--side-active) font-medium text-(--side-strong)"
          : "bg-transparent font-normal text-(--side-text) hover:bg-(--side-hover)",
      )}
    >
      {dot && (
        <span
          aria-hidden
          className="size-[7px] shrink-0 rounded-[50%]"
          style={{ backgroundColor: dot }}
        />
      )}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {count !== undefined && (
        <span
          className={cn(
            "shrink-0 text-[13px]",
            !applied && "text-(--side-label)",
          )}
        >
          {count}
        </span>
      )}
      {applied && (
        <X
          aria-hidden
          size={14}
          strokeWidth={1.75}
          stroke="var(--side-accent)"
          className="shrink-0"
        />
      )}
    </button>
  );
};
