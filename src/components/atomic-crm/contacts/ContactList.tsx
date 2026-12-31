import jsonExport from "jsonexport/dist";
import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import {
  downloadCSV,
  FilterLiveForm,
  InfiniteListBase,
  useGetIdentity,
  useListContext,
  useTranslate,
  type Exporter,
} from "ra-core";
import { BulkActionsToolbar } from "@/components/admin/bulk-actions-toolbar";
import { BulkDeleteButton } from "@/components/admin/bulk-delete-button";
import { BulkExportButton } from "@/components/admin/bulk-export-button";
import { CreateButton } from "@/components/admin/create-button";
import { ExportButton } from "@/components/admin/export-button";
import { List } from "@/components/admin/list";
import { SearchInput } from "@/components/admin/search-input";
import { SelectAllButton } from "@/components/admin/select-all-button";
import { SortButton } from "@/components/admin/sort-button";
import { cn } from "@/lib/utils";

import type { Company, Contact, Sale, Tag } from "../types";
import { BulkTagButton } from "./BulkTagButton";
import { ContactEmpty } from "./ContactEmpty";
import { withDirectChannels } from "./directChannels";
import { DataImportButton } from "../dataImport/DataImportButton";
import {
  ContactListContent,
  ContactListContentMobile,
} from "./ContactListContent";
import {
  ContactListFilterSummary,
  ContactListFilter,
  ContactSideFilters,
} from "./ContactListFilter";
import { ProspectCohortSwitch } from "./ProspectCohortSwitch";
import { TopToolbar } from "../layout/TopToolbar";
import { InfinitePagination } from "../misc/InfinitePagination";
import MobileHeader from "../layout/MobileHeader";
import { MobileContent } from "../layout/MobileContent";

const queryOptions = {
  meta: { prospect: true },
  onError: () => {
    /* Disable error notification as the list layouts show the error */
  },
};

export const ContactList = () => {
  const { identity } = useGetIdentity();

  if (!identity) return null;

  return (
    <List
      title={false}
      actions={<ContactListActions />}
      perPage={25}
      sort={{ field: "last_seen", order: "DESC" }}
      exporter={exporter}
      queryOptions={queryOptions}
    >
      <ContactListLayoutDesktop />
    </List>
  );
};

const useClearAllFilters = () => {
  const { setFilters } = useListContext();
  const [clearCount, setClearCount] = useState(0);

  const clearAllFilters = () => {
    // FilterLiveForm applies a pending edit when it unmounts. Remount the filters
    // first, so that the edit cannot land after the clear.
    flushSync(() => setClearCount((count) => count + 1));
    setFilters({}, []);
  };
  return { clearCount, clearAllFilters };
};

const ContactListLayoutDesktop = () => {
  const translate = useTranslate();
  const { data, error, isPending, isPlaceholderData, filterValues } =
    useListContext();
  const { clearCount, clearAllFilters } = useClearAllFilters();

  const hasFilters = filterValues && Object.keys(filterValues).length > 0;

  if (
    !isPending &&
    !isPlaceholderData &&
    !error &&
    !data?.length &&
    !hasFilters
  ) {
    return <ContactEmpty />;
  }

  return (
    <div className="flex flex-col gap-6">
      <ContactSideFilters />
      <div className="flex flex-wrap items-center gap-4">
        <div className="w-72">
          <FilterLiveForm key={clearCount}>
            <SearchInput
              source="q"
              placeholder={translate("resources.contacts.filters.search")}
            />
          </FilterLiveForm>
        </div>
        <div className="flex-1">
          <ProspectCohortSwitch />
        </div>
      </div>
      <ContactListContent onClearFilters={clearAllFilters} />
      <BulkActionsToolbar>
        <ContactBulkActionButtons />
      </BulkActionsToolbar>
    </div>
  );
};

const ContactBulkActionButtons = () => (
  <>
    <SelectAllButton />
    <BulkTagButton />
    <BulkExportButton />
    <BulkDeleteButton />
  </>
);

const BOARD_TITLE_ROW_HEIGHT = "min-h-[60.25px]";

const ContactListActions = () => (
  <TopToolbar className={cn(BOARD_TITLE_ROW_HEIGHT, "items-start")}>
    <SortButton fields={["first_name", "last_name", "last_seen"]} />
    <DataImportButton resource="contacts" />
    <ExportButton exporter={exporter} />
    <CreateButton />
  </TopToolbar>
);

export const ContactListMobile = () => {
  const { identity } = useGetIdentity();
  if (!identity) return null;

  return (
    <InfiniteListBase
      perPage={25}
      sort={{ field: "last_seen", order: "DESC" }}
      exporter={exporter}
      queryOptions={queryOptions}
    >
      <ContactListLayoutMobile />
    </InfiniteListBase>
  );
};

const ContactListLayoutMobile = () => {
  const translate = useTranslate();
  const {
    isPending,
    isPlaceholderData,
    data,
    error,
    filterValues,
    displayedFilters,
    setFilters,
  } = useListContext();
  const { clearCount, clearAllFilters } = useClearAllFilters();

  // No search box here to show or clear a name search set on desktop or in a URL
  const { q, ...filtersWithoutSearch } = filterValues ?? {};
  useEffect(() => {
    if (q != null) {
      setFilters(filtersWithoutSearch, displayedFilters);
    }
  });

  const hasFilters = filterValues && Object.keys(filterValues).length > 0;

  if (
    !isPending &&
    !isPlaceholderData &&
    !error &&
    !data?.length &&
    !hasFilters
  ) {
    return <ContactEmpty />;
  }

  return (
    <div>
      <MobileHeader>
        {/* No name search here: the header's global search finds contacts */}
        <div className="flex flex-1 items-center justify-between">
          <h1 className="text-xl font-semibold">
            {translate("resources.contacts.name", { smart_count: 2 })}
          </h1>
          <ContactListFilter key={clearCount} />
        </div>
      </MobileHeader>
      <MobileContent>
        <div className="mb-4">
          <ProspectCohortSwitch />
        </div>
        <ContactListFilterSummary />
        <ContactListContentMobile onClearFilters={clearAllFilters} />
        {!error && (
          <div className="flex justify-center">
            <InfinitePagination />
          </div>
        )}
      </MobileContent>
    </div>
  );
};

const exporter: Exporter<Contact> = async (contacts, fetchRelatedRecords) => {
  const records = await withDirectChannels(contacts);
  const companies = await fetchRelatedRecords<Company>(
    records,
    "company_id",
    "companies",
  );
  const sales = await fetchRelatedRecords<Sale>(records, "sales_id", "sales");
  const tags = await fetchRelatedRecords<Tag>(records, "tags", "tags");

  const rows = records.map(({ prospect: _prospect, ...contact }) => {
    const exportedContact = {
      ...contact,
      company:
        contact.company_id != null
          ? companies[contact.company_id].name
          : undefined,
      sales:
        contact.sales_id != null
          ? `${sales[contact.sales_id].first_name} ${sales[contact.sales_id].last_name}`
          : undefined,
      tags: contact.tags.map((tagId) => tags[tagId].name).join(", "),
      email_work: contact.email_jsonb?.find((email) => email.type === "Work")
        ?.email,
      email_home: contact.email_jsonb?.find((email) => email.type === "Home")
        ?.email,
      email_other: contact.email_jsonb?.find((email) => email.type === "Other")
        ?.email,
      email_jsonb: JSON.stringify(contact.email_jsonb),
      email_fts: undefined,
      phone_work: contact.phone_jsonb?.find((phone) => phone.type === "Work")
        ?.number,
      phone_home: contact.phone_jsonb?.find((phone) => phone.type === "Home")
        ?.number,
      phone_other: contact.phone_jsonb?.find((phone) => phone.type === "Other")
        ?.number,
      phone_jsonb: JSON.stringify(contact.phone_jsonb),
      phone_fts: undefined,
    };
    delete exportedContact.email_fts;
    delete exportedContact.phone_fts;
    return exportedContact;
  });
  return jsonExport(rows, {}, (_err: any, csv: string) => {
    downloadCSV(csv, "contacts");
  });
};
