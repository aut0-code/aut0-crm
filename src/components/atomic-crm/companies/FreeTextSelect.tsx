import { ChevronDown } from "lucide-react";
import { useTranslate } from "ra-core";
import { useState, type AriaAttributes } from "react";

import { Button } from "@/components/ui/button";
import {
  Command,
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

export const FreeTextSelect = ({
  id,
  value,
  suggestions,
  maxLength,
  isReadOnly,
  onChange,
  ...ariaProps
}: {
  id: string;
  value: string;
  suggestions: readonly string[];
  maxLength: number;
  isReadOnly: boolean;
  onChange: (value: string) => void;
} & Pick<AriaAttributes, "aria-invalid" | "aria-describedby">) => {
  const translate = useTranslate();
  const [isOpen, setIsOpen] = useState(false);
  const [search, setSearch] = useState("");
  const typed = search.trim();

  const handleOpenChange = (open: boolean) => {
    setIsOpen(open && !isReadOnly);
    setSearch("");
  };
  const handleSelect = (selected: string) => {
    onChange(selected);
    handleOpenChange(false);
  };

  return (
    <Popover open={isOpen} onOpenChange={handleOpenChange}>
      <PopoverTrigger
        render={
          <Button
            id={id}
            type="button"
            variant="outline"
            role="combobox"
            aria-expanded={isOpen}
            {...ariaProps}
            className="h-10 w-full justify-between bg-card px-3 text-[14.5px] leading-[normal] font-normal max-md:h-11"
          />
        }
      >
        <span className="min-w-0 truncate">{value}</span>
        <ChevronDown aria-hidden className="text-muted-foreground" />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-(--anchor-width) min-w-[180px] p-0"
      >
        <Command>
          <CommandInput
            value={search}
            maxLength={maxLength}
            onValueChange={setSearch}
          />
          <CommandList>
            <CommandGroup>
              {suggestions.map((suggestion) => (
                <CommandItem
                  key={suggestion}
                  value={suggestion}
                  onSelect={() => handleSelect(suggestion)}
                >
                  {suggestion}
                </CommandItem>
              ))}
              {typed && !suggestions.includes(typed) && (
                <CommandItem value={typed} onSelect={() => handleSelect(typed)}>
                  <span className="min-w-0 wrap-anywhere">
                    {translate("crm.companies.vendor.dialog.use_value", {
                      value: typed,
                    })}
                  </span>
                </CommandItem>
              )}
              {value && !typed && (
                <CommandItem onSelect={() => handleSelect("")}>
                  {translate("crm.companies.vendor.dialog.clear")}
                </CommandItem>
              )}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
};
