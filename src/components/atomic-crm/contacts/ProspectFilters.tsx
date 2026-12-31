import { useQuery } from "@tanstack/react-query";
import { Building2, PhoneCall, Stethoscope } from "lucide-react";
import {
  type DataProvider,
  FilterLiveForm,
  useDataProvider,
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
import {
  SideFilterGroup,
  SideFilterOption,
  SideFilterSelect,
} from "../layout/side-section";
import { ActiveFilterButton } from "../misc/ActiveFilterButton";
import type { Company, Contact } from "../types";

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

const API_MAX_ROWS = 1000;

// Pages follow the unique id: with a name shared across a page boundary, sorting
// by name can repeat one record and skip another.
const readAll = async <Row extends Company | Contact>(
  dataProvider: DataProvider,
  resource: string,
  field: keyof Row & string,
  page = 1,
): Promise<Row[]> => {
  const { data } = await dataProvider.getList<Row>(resource, {
    pagination: { page, perPage: API_MAX_ROWS },
    sort: { field: "id", order: "ASC" },
    filter: {},
    meta: { columns: ["id", field] },
  });
  if (data.length < API_MAX_ROWS) return data;
  return [
    ...data,
    ...(await readAll<Row>(dataProvider, resource, field, page + 1)),
  ];
};

const useAllRecords = <Row extends Company | Contact>(
  resource: string,
  field: keyof Row & string,
) => {
  const dataProvider = useDataProvider();
  return useQuery({
    queryKey: [resource, "filterChoices", field],
    queryFn: async () => {
      const records = await readAll<Row>(dataProvider, resource, field);
      const getText = (record: Row) => String(record[field] ?? "");
      return [...records].sort((a, b) => getText(a).localeCompare(getText(b)));
    },
  });
};

export const ProspectSideFilters = () => {
  const translate = useTranslate();
  const { filterValues } = useListContext();
  const { data: practices } = useAllRecords<Company>("companies", "name");
  const { data: contacts } = useAllRecords<Contact>("contacts", "title");
  const specialties =
    contacts &&
    new Set(
      [
        ...contacts.map(({ title }) => title?.trim()),
        filterValues["title@ilike"],
      ].filter(Boolean),
    );

  return (
    <>
      <SideFilterGroup
        icon={Building2}
        label={translate("resources.contacts.filters.practice")}
      >
        <SideFilterSelect
          source="company_id"
          placeholder={translate("crm.contacts.side.any_practice")}
          choices={practices?.map(({ id, name }) => ({ id, label: name }))}
        />
      </SideFilterGroup>
      <SideFilterGroup
        icon={Stethoscope}
        label={translate("resources.contacts.filters.specialty")}
      >
        <SideFilterSelect
          source="title@ilike"
          placeholder={translate("crm.contacts.side.any_specialty")}
          choices={
            specialties &&
            [...specialties].map((title) => ({ id: title, label: title }))
          }
        />
      </SideFilterGroup>
      <SideFilterGroup
        icon={PhoneCall}
        label={translate("resources.contacts.filters.contactability")}
      >
        {CONTACTABILITY_FILTERS.map(({ label, value }) => (
          <SideFilterOption
            key={label}
            label={translate(label)}
            value={value}
          />
        ))}
      </SideFilterGroup>
    </>
  );
};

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
