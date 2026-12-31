import { useContext, useRef, useState } from "react";
import { defaultFilter } from "cmdk";
import { useListContext, useTranslate } from "ra-core";
import { ChevronDown, X } from "lucide-react";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import {
  removeFilterKeys,
  SideFilterGroupLabelContext,
  useRegisterSideFilter,
} from "./sideFilters";

export type SideFilterChoice = { id: string | number; label: string };

const matchLabel = (_id: string, search: string, keywords?: string[]) =>
  defaultFilter(keywords?.join(" ") ?? "", search);

export const SideFilterSelect = ({
  source,
  placeholder,
  choices,
  clearKeys = [],
}: {
  source: string;
  placeholder: string;
  /** Leave undefined while the list is loading or after it failed. */
  choices?: readonly SideFilterChoice[];
  clearKeys?: readonly string[];
}) => {
  const translate = useTranslate();
  const { filterValues, setFilters } = useListContext();
  const groupLabel = useContext(SideFilterGroupLabelContext);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [isOpen, setIsOpen] = useState(false);

  const name = groupLabel ?? placeholder;
  const value = filterValues[source];
  const applied = value !== undefined && value !== "";
  const selected = choices?.find(({ id }) => String(id) === String(value));
  const appliedLabel = selected?.label ?? name;
  useRegisterSideFilter([source]);

  const handleSelect = (id: SideFilterChoice["id"]) => {
    setFilters({ ...removeFilterKeys(filterValues, clearKeys), [source]: id });
    setIsOpen(false);
  };

  const handleRemove = () => {
    setFilters(removeFilterKeys(filterValues, [source]));
    triggerRef.current?.focus();
  };

  return (
    <div className="flex px-3">
      <Popover open={isOpen} onOpenChange={setIsOpen}>
        <PopoverTrigger
          ref={triggerRef}
          aria-label={selected ? `${name}: ${selected.label}` : name}
          className={cn(
            "flex h-8 min-w-0 flex-1 cursor-pointer items-center justify-between border border-(--side-control-border) text-left text-[14px] leading-[normal] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
            applied
              ? "rounded-l-[7px] border-r-0 bg-(--side-active) pr-1 pl-[11px] font-medium text-(--side-strong)"
              : "rounded-[7px] bg-(--side-control) pr-[9px] pl-[11px] font-normal text-(--side-text)",
          )}
        >
          <span className="min-w-0 truncate">
            {applied ? appliedLabel : placeholder}
          </span>
          {!applied && (
            <ChevronDown
              aria-hidden
              size={14}
              strokeWidth={1.75}
              stroke="var(--side-label)"
              className="shrink-0"
            />
          )}
        </PopoverTrigger>
        <PopoverContent
          align="start"
          aria-label={name}
          className="w-(--anchor-width) min-w-[180px] p-0"
        >
          <Command label={name} filter={matchLabel}>
            <CommandInput
              placeholder={translate("crm.sideSection.search")}
              className="h-full rounded-md px-1.5 placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid"
            />
            <CommandList label={name}>
              {choices && (
                <>
                  <CommandEmpty>
                    {translate("crm.sideSection.no_results")}
                  </CommandEmpty>
                  <CommandGroup>
                    {choices.map((choice) => (
                      <CommandItem
                        key={choice.id}
                        value={String(choice.id)}
                        keywords={[choice.label]}
                        onSelect={() => handleSelect(choice.id)}
                      >
                        <span className="min-w-0 wrap-anywhere">
                          {choice.label}
                        </span>
                      </CommandItem>
                    ))}
                  </CommandGroup>
                </>
              )}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {applied && (
        <button
          type="button"
          aria-label={translate("crm.sideSection.remove_filter", {
            name: appliedLabel,
          })}
          onClick={handleRemove}
          className="flex h-8 shrink-0 cursor-pointer items-center rounded-r-[7px] border border-l-0 border-(--side-control-border) bg-(--side-active) pr-[9px] pl-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <X
            aria-hidden
            size={14}
            strokeWidth={1.75}
            stroke="var(--side-accent)"
          />
        </button>
      )}
    </div>
  );
};
