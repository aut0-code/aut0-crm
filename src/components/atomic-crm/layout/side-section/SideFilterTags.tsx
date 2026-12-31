import { useListContext } from "ra-core";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";
import { useTags } from "../../tags/useTags";
import {
  isFilterApplied,
  toggleFilter,
  useRegisterSideFilter,
} from "./sideFilters";

const TAGS_FILTER = "tags@cs";

export const SideFilterTags = () => {
  const { data: tags } = useTags();
  const { filterValues, setFilters } = useListContext();
  useRegisterSideFilter({
    keys: [TAGS_FILTER],
    applied: Boolean(filterValues[TAGS_FILTER]),
  });

  if (!tags?.length) return null;

  return (
    <div className="flex flex-wrap gap-[6px] px-3 pt-[2px]">
      {tags.map(({ id, name }) => {
        const value = { [TAGS_FILTER]: `{${id}}` };
        const applied = isFilterApplied(value, filterValues);
        return (
          <button
            key={id}
            type="button"
            aria-pressed={applied}
            onClick={() => setFilters(toggleFilter(value, filterValues))}
            className={cn(
              "flex h-[26px] max-w-full cursor-pointer items-center gap-1 rounded-[999px] border border-(--side-control-border) px-[10px] text-[13px] leading-[normal] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
              applied
                ? "bg-(--side-active) font-medium text-(--side-strong)"
                : "bg-(--side-control) font-normal text-(--side-text)",
            )}
          >
            <span className="min-w-0 truncate">{name}</span>
            {applied && (
              <X
                aria-hidden
                size={12}
                strokeWidth={1.75}
                stroke="var(--side-accent)"
                className="shrink-0"
              />
            )}
          </button>
        );
      })}
    </div>
  );
};
