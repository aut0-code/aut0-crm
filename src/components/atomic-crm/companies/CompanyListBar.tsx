import { ArrowUpDown, Search } from "lucide-react";
import {
  FilterLiveForm,
  useInput,
  useListContext,
  useTranslate,
} from "ra-core";
import type { ComponentProps } from "react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";

import { SegmentedControl } from "../misc/redesign/SegmentedControl";

const TYPE_FILTERS = ["all", "provider", "rcm"] as const;
const SORT_FIELDS = ["name", "created_at", "nb_contacts"];

export const TypeSwitch = ({
  size,
}: Pick<ComponentProps<typeof SegmentedControl>, "size">) => {
  const translate = useTranslate();
  const { filterValues, setFilters } = useListContext();

  return (
    <SegmentedControl
      size={size}
      aria-label={translate("crm.companies.types.label")}
      options={TYPE_FILTERS.map((value) => ({
        value,
        label: translate(`crm.companies.types.${value}`),
      }))}
      value={filterValues.company_type ?? "all"}
      onChange={(type) =>
        setFilters({
          ...filterValues,
          company_type: type === "all" ? undefined : type,
        })
      }
    />
  );
};

export const SearchField = () => {
  const translate = useTranslate();
  const { id, field } = useInput({ source: "q" });
  const label = translate("crm.companies.search");

  return (
    <div className="relative">
      <Search
        aria-hidden
        size={16}
        strokeWidth={1.75}
        className="pointer-events-none absolute inset-y-0 left-[11px] my-auto text-muted-foreground"
      />
      <Input
        {...field}
        id={id}
        type="search"
        aria-label={label}
        placeholder={label}
        className="block h-9 pr-3 pl-[34px] text-sm"
      />
    </div>
  );
};

const SortMenu = () => {
  const translate = useTranslate();
  const { sort, setSort } = useListContext();
  const labelOf = (field: string) =>
    translate(`crm.companies.sort.fields.${field}`);
  const nextOrder = (field: string) =>
    field === sort.field && sort.order === "ASC" ? "DESC" : "ASC";

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            className="ml-auto"
            aria-label={translate("crm.companies.sort.label", {
              field: labelOf(sort.field),
            })}
          />
        }
      >
        <ArrowUpDown />
        {labelOf(sort.field)}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {SORT_FIELDS.map((field) => (
          <DropdownMenuItem
            key={field}
            onClick={() => setSort({ field, order: nextOrder(field) })}
          >
            {labelOf(field)} {translate(`ra.sort.${nextOrder(field)}`)}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

export const CompanyListBar = ({ clearCount }: { clearCount: number }) => (
  <div data-region="filters" className="flex flex-wrap items-center gap-2.5">
    <TypeSwitch />
    <div className="max-w-[260px] flex-[1_1_200px]">
      <FilterLiveForm key={clearCount}>
        <SearchField />
      </FilterLiveForm>
    </div>
    <SortMenu />
  </div>
);
