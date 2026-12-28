import { Building2, PhoneCall, Stethoscope } from "lucide-react";
import {
  FilterLiveForm,
  useGetOne,
  useListContext,
  useTranslate,
} from "ra-core";
import { AutocompleteInput } from "@/components/admin/autocomplete-input";
import { ReferenceInput } from "@/components/admin/reference-input";
import { TextInput } from "@/components/admin/text-input";
import { ToggleFilterButton } from "@/components/admin/toggle-filter-button";
import { useIsMobile } from "@/hooks/use-mobile";

import { FilterCategory } from "../filters/FilterCategory";
import { ActiveFilterButton } from "../misc/ActiveFilterButton";
import type { Company } from "../types";

const CONTACTABILITY_FILTERS = [
  {
    label: "resources.contacts.filters.contactable",
    value: { prospect_contactable: true },
  },
  {
    label: "resources.contacts.filters.not_contactable",
    value: { prospect_contactable: false },
  },
];

export const ProspectFilters = () => {
  const translate = useTranslate();
  const isMobile = useIsMobile();
  const specialtyLabel = translate("resources.contacts.filters.specialty");

  return (
    <>
      <FilterLiveForm>
        <div className="flex flex-col gap-4">
          <FilterCategory
            label="resources.contacts.filters.practice"
            icon={<Building2 />}
          >
            <ReferenceInput
              source="company_id"
              reference="companies"
              sort={{ field: "name", order: "ASC" }}
            >
              <AutocompleteInput
                className="w-full"
                label={false}
                helperText={false}
                clearable
                modal={isMobile}
                optionText="name"
                placeholder={translate("resources.contacts.filters.practice")}
              />
            </ReferenceInput>
          </FilterCategory>
          <FilterCategory
            label="resources.contacts.filters.specialty"
            icon={<Stethoscope />}
          >
            <TextInput
              source="title@ilike"
              className="w-full"
              label={false}
              helperText={false}
              aria-label={specialtyLabel}
              placeholder={specialtyLabel}
            />
          </FilterCategory>
        </div>
      </FilterLiveForm>
      <FilterCategory
        label="resources.contacts.filters.contactability"
        icon={<PhoneCall />}
      >
        {CONTACTABILITY_FILTERS.map(({ label, value }) => (
          <ToggleFilterButton
            key={label}
            className="w-auto md:w-full justify-between h-10 md:h-8"
            label={label}
            value={value}
            size={isMobile ? "lg" : undefined}
          />
        ))}
      </FilterCategory>
    </>
  );
};

export const ProspectFilterSummary = () => {
  const { filterValues } = useListContext();
  const { company_id: practiceId, "title@ilike": specialty } =
    filterValues ?? {};
  const { data: practice } = useGetOne<Company>(
    "companies",
    { id: practiceId },
    { enabled: practiceId != null },
  );

  return (
    <>
      {practiceId != null && (
        <ActiveFilterButton
          className="w-auto justify-between h-8"
          label={practice?.name ?? "resources.contacts.filters.practice"}
          value={{ company_id: practiceId }}
        />
      )}
      {specialty != null && (
        <ActiveFilterButton
          className="w-auto justify-between h-8"
          label={<span>{specialty}</span>}
          value={{ "title@ilike": specialty }}
        />
      )}
      {CONTACTABILITY_FILTERS.map(({ label, value }) => (
        <ActiveFilterButton
          key={label}
          className="w-auto justify-between h-8"
          label={label}
          value={value}
        />
      ))}
    </>
  );
};
