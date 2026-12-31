import jsonExport from "jsonexport/dist";
import { ArrowUpDown, ChevronLeft, Plus, Search } from "lucide-react";
import { useEffect } from "react";
import {
  downloadCSV,
  FilterLiveForm,
  InfiniteListBase,
  ListBase,
  useCreatePath,
  useGetIdentity,
  useGetList,
  useInput,
  useListContext,
  useTranslate,
  type Exporter,
} from "ra-core";
import { Link } from "react-router";
import { BulkActionsToolbar } from "@/components/admin/bulk-actions-toolbar";
import { BulkDeleteButton } from "@/components/admin/bulk-delete-button";
import { BulkExportButton } from "@/components/admin/bulk-export-button";
import { ExportButton } from "@/components/admin/export-button";
import { SelectAllButton } from "@/components/admin/select-all-button";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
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
import {
  DesktopCohortSwitch,
  ProspectCohortSwitch,
} from "./ProspectCohortSwitch";
import { InfinitePagination } from "../misc/InfinitePagination";
import { PageTitle } from "../misc/redesign/PageTitle";
import { useClearAllFilters } from "../misc/useClearAllFilters";
import MobileHeader from "../layout/MobileHeader";
import { MobileContent } from "../layout/MobileContent";

const SORT_FIELDS = ["first_name", "last_name", "last_seen"];
const COUNT_ONLY = { pagination: { page: 1, perPage: 1 } };
const NO_BREAK_SPACE = "\u00a0";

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
    <ListBase
      perPage={25}
      sort={{ field: "last_seen", order: "DESC" }}
      exporter={exporter}
      queryOptions={queryOptions}
    >
      <ContactListLayoutDesktop />
    </ListBase>
  );
};

const useHasFilters = () =>
  Object.values(useListContext().filterValues ?? {}).some(
    (value) => value !== undefined && value !== null && value !== "",
  );

const ContactListLayoutDesktop = () => {
  const { data, error, isPending, isPlaceholderData } = useListContext();
  const { clearCount, clearAllFilters } = useClearAllFilters();
  const hasFilters = useHasFilters();
  const isEmpty =
    !isPending && !isPlaceholderData && !error && !data?.length && !hasFilters;

  return (
    <div className="flex flex-col gap-6">
      <ContactListTitle />
      {isEmpty ? (
        <ContactEmpty />
      ) : (
        <>
          <ContactSideFilters />
          <ContactListBar clearCount={clearCount} />
          <ContactListContent onClearFilters={clearAllFilters} />
          <ContactPager />
          <BulkActionsToolbar>
            <ContactBulkActionButtons />
          </BulkActionsToolbar>
        </>
      )}
    </div>
  );
};

const useContactTotals = () => {
  const translate = useTranslate();
  const { error, isPending, isPlaceholderData, total } = useListContext();
  const hasFilters = useHasFilters();
  const { total: people } = useGetList<Contact>("contacts", COUNT_ONLY, {
    enabled: hasFilters,
  });
  const { total: companies } = useGetList<Company>("companies", COUNT_ONLY, {
    enabled: !hasFilters,
  });
  const comparedTotal = hasFilters ? people : companies;

  if (
    isPending ||
    isPlaceholderData ||
    error ||
    total === undefined ||
    comparedTotal === undefined
  ) {
    return NO_BREAK_SPACE;
  }
  return hasFilters
    ? translate("crm.contacts.totals.filtered", {
        count: total,
        smart_count: comparedTotal,
      })
    : translate("crm.contacts.totals.at_companies", {
        people: translate("crm.contacts.totals.people", total),
        companies: translate("crm.contacts.totals.companies", comparedTotal),
      });
};

const ContactListTitle = () => {
  const translate = useTranslate();
  const createPath = useCreatePath();

  return (
    <PageTitle
      data-region="title"
      title={translate("crm.contacts.title")}
      subtitle={<span aria-live="polite">{useContactTotals()}</span>}
      actions={
        <>
          <DataImportButton
            resource="contacts"
            label={translate("crm.contacts.import")}
          />
          <ExportButton />
          <Link
            className={cn(buttonVariants())}
            to={createPath({ resource: "contacts", type: "create" })}
          >
            <Plus />
            {translate("crm.contacts.new")}
          </Link>
        </>
      }
    />
  );
};

const ContactSearchField = () => {
  const translate = useTranslate();
  const { id, field } = useInput({ source: "q" });
  const label = translate("crm.contacts.search");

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

const ContactSortMenu = () => {
  const translate = useTranslate();
  const { sort, setSort } = useListContext();
  const labelOf = (field: string) =>
    translate(`crm.contacts.sort.fields.${field}`);
  const nextOrder = (field: string) =>
    field === sort.field && sort.order === "ASC" ? "DESC" : "ASC";

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            className="ml-auto"
            aria-label={translate("crm.contacts.sort.label", {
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

const ContactListBar = ({ clearCount }: { clearCount: number }) => (
  <div data-region="filters" className="flex flex-wrap items-center gap-2.5">
    <DesktopCohortSwitch />
    <div className="max-w-[280px] flex-[1_1_200px]">
      <FilterLiveForm key={clearCount}>
        <ContactSearchField />
      </FilterLiveForm>
    </div>
    <ContactSortMenu />
  </div>
);

const ContactPager = () => {
  const translate = useTranslate();
  const {
    data,
    error,
    page,
    perPage,
    total = 0,
    hasPreviousPage,
    hasNextPage,
    setPage,
  } = useListContext();

  if (error || !data?.length) return null;

  return (
    <div
      data-region="pager"
      className="flex flex-wrap items-center justify-between gap-3 text-sm leading-[1.45] text-foreground-soft"
    >
      <span>
        {translate("crm.contacts.pager.range", {
          from: (page - 1) * perPage + 1,
          to: Math.min(page * perPage, total),
          smart_count: total,
        })}
      </span>
      <span className="flex gap-2">
        <Button
          variant="outline"
          aria-disabled={!hasPreviousPage}
          onClick={() => hasPreviousPage && setPage(page - 1)}
        >
          <ChevronLeft />
          {translate("crm.contacts.pager.previous")}
        </Button>
        <Button
          variant="outline"
          aria-disabled={!hasNextPage}
          onClick={() => hasNextPage && setPage(page + 1)}
        >
          {translate("crm.contacts.pager.next")}
        </Button>
      </span>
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
