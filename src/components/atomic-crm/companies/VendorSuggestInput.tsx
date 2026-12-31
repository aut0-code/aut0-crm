import { Autocomplete } from "@base-ui/react/autocomplete";
import { useGetList, useTranslate } from "ra-core";
import { useState, type AriaAttributes } from "react";

import { Input } from "@/components/ui/input";

import type { Company } from "../types";
import { MAX_VENDOR_TEXT_LENGTH, type VendorChoice } from "./vendorFacts";

const MAX_SUGGESTIONS = 25;
const FIXED_KINDS = ["in_house", "not_known"] as const;

type Suggestion = { key: string; label: string; choice: VendorChoice };

const useSuggestions = (query: string, isOpen: boolean) => {
  const translate = useTranslate();
  const { data, error } = useGetList<Company>(
    "companies",
    {
      filter: {
        "company_type@eq": "rcm",
        ...(query && { "name@ilike": query }),
      },
      pagination: { page: 1, perPage: MAX_SUGGESTIONS },
      sort: { field: "name", order: "ASC" },
      meta: { columns: ["id", "name"] },
    },
    { enabled: isOpen },
  );

  const fixed = FIXED_KINDS.map((kind): Suggestion => ({
    key: kind,
    label: translate(`resources.companies.vendor_arrangements.${kind}`),
    choice: { kind },
  })).filter(({ label }) => label.toLowerCase().includes(query.toLowerCase()));
  const companies = (data ?? []).map(({ id, name }): Suggestion => ({
    key: `company-${id}`,
    label: name,
    choice: { kind: "outside_vendor", name, companyId: id },
  }));
  return { suggestions: [...fixed, ...companies], data, error };
};

export const VendorSuggestInput = ({
  id,
  choice,
  linkedName,
  isReadOnly,
  onChange,
  ...ariaProps
}: {
  id: string;
  choice: VendorChoice;
  linkedName: string;
  isReadOnly: boolean;
  onChange: (choice: VendorChoice) => void;
} & Pick<AriaAttributes, "aria-invalid" | "aria-describedby">) => {
  const translate = useTranslate();
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState("");
  const { suggestions, data, error } = useSuggestions(query.trim(), isOpen);

  const isOutside = choice.kind === "outside_vendor";
  const text = isOutside
    ? choice.name || (choice.companyId === null ? "" : linkedName)
    : translate(`resources.companies.vendor_arrangements.${choice.kind}`);

  return (
    <Autocomplete.Root
      mode="none"
      items={suggestions}
      itemToStringValue={({ label }: Suggestion) => label}
      value={text}
      onValueChange={(name, { reason }) => {
        if (reason !== "input-change") return;
        setQuery(name);
        onChange({ kind: "outside_vendor", name, companyId: null });
      }}
      open={isOpen}
      onOpenChange={(open, { reason }) => {
        if (open && reason !== "input-change") setQuery("");
        setIsOpen(open);
      }}
      openOnInputClick
      readOnly={isReadOnly}
    >
      <Autocomplete.Input
        id={id}
        render={<Input />}
        autoComplete="off"
        maxLength={MAX_VENDOR_TEXT_LENGTH}
        {...ariaProps}
        onClick={({ currentTarget }) => {
          if (!isOutside) currentTarget.select();
        }}
      />
      <Autocomplete.Portal>
        <Autocomplete.Positioner
          sideOffset={4}
          align="start"
          className="isolate z-50"
        >
          <Autocomplete.Popup className="max-h-[min(20rem,var(--available-height))] w-(--anchor-width) overflow-y-auto rounded-[calc(var(--radius)+2px)] border bg-popover p-1.5 text-[14.5px] text-popover-foreground shadow-resting">
            <Autocomplete.List>
              {({ key, label, choice }: Suggestion) => (
                <Autocomplete.Item
                  key={key}
                  value={{ key, label, choice }}
                  onClick={() => onChange(choice)}
                  className="flex min-h-[38px] cursor-default items-center rounded-md px-2.5 py-1.5 wrap-anywhere outline-hidden select-none data-highlighted:bg-muted"
                >
                  {label}
                </Autocomplete.Item>
              )}
            </Autocomplete.List>
            <Autocomplete.Empty className="px-2.5 text-[13.5px] text-muted-foreground">
              {data && (
                <p className="py-1.5">
                  {translate("crm.companies.vendor.dialog.no_match")}
                </p>
              )}
            </Autocomplete.Empty>
            <Autocomplete.Status className="px-2.5 text-[13.5px] text-muted-foreground">
              {!data && (
                <p className="py-1.5">
                  {translate(
                    error ? "crm.companies.load_error" : "crm.common.loading",
                  )}
                </p>
              )}
            </Autocomplete.Status>
          </Autocomplete.Popup>
        </Autocomplete.Positioner>
      </Autocomplete.Portal>
    </Autocomplete.Root>
  );
};
