import { ChevronLeft, Plus, RefreshCw } from "lucide-react";
import jsonExport from "jsonexport/dist";
import {
  downloadCSV,
  type Exporter,
  ListBase,
  useCreatePath,
  useGetIdentity,
  useGetList,
  useListContext,
  useTranslate,
} from "ra-core";
import { Link } from "react-router";

import { ExportButton } from "@/components/admin/export-button";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { AlertBanner, ListSkeleton } from "../misc/redesign";
import { PageTitle } from "../misc/redesign/PageTitle";
import { useClearAllFilters } from "../misc/useClearAllFilters";
import type { Company, CompanyType, Sale } from "../types";
import { CompanyEmpty, CompanyNoMatch } from "./CompanyEmpty";
import { CompanyListBar } from "./CompanyListBar";
import { CompanyListFilter } from "./CompanyListFilter";
import { CompanyTable } from "./CompanyTable";
import {
  companyLocation,
  VENDOR_LABELS,
  vendorWording,
} from "./companyWording";

const NO_BREAK_SPACE = "\u00a0";

export const CompanyList = () => {
  const { identity } = useGetIdentity();
  if (!identity) return null;
  return (
    <ListBase perPage={25} sort={{ field: "name", order: "ASC" }}>
      <CompanyListFilter />
      <div className="flex flex-col gap-6">
        <CompanyListTitle />
        <CompanyListContent />
      </div>
    </ListBase>
  );
};

const useCompanyTotal = (type: CompanyType) =>
  useGetList<Company>("companies", {
    pagination: { page: 1, perPage: 1 },
    filter: { company_type: type },
  }).total;

const useCompanyExporter = (): Exporter<Company> => {
  const translate = useTranslate();
  return async (companies, fetchRelatedRecords) => {
    const [vendors, sales] = await Promise.all([
      fetchRelatedRecords<Company>(companies, "vendor_company_id", "companies"),
      fetchRelatedRecords<Sale>(companies, "sales_id", "sales"),
    ]);

    const vendorOf = (company: Company) => {
      const wording = vendorWording(company);
      const label = translate(VENDOR_LABELS[wording]);
      if (wording !== "outside_vendor") return label;
      return (
        company.vendor_name ||
        vendors[company.vendor_company_id!]?.name ||
        label
      );
    };
    const managerOf = ({ sales_id }: Company) => {
      const manager = sales[sales_id!];
      return manager && `${manager.first_name} ${manager.last_name}`;
    };

    const rows = companies.map((company) => ({
      ...company,
      type: translate(
        `resources.companies.company_types.${company.company_type ?? "provider"}`,
      ),
      location: companyLocation(company),
      current_vendor: vendorOf(company),
      account_manager: managerOf(company),
    }));
    downloadCSV(await jsonExport(rows), "companies");
  };
};

const CompanyListTitle = () => {
  const translate = useTranslate();
  const createPath = useCreatePath();
  const exporter = useCompanyExporter();
  const providers = useCompanyTotal("provider");
  const rcm = useCompanyTotal("rcm");
  const hasTotals = providers !== undefined && rcm !== undefined;

  return (
    <PageTitle
      data-region="title"
      title={translate("crm.companies.title")}
      subtitle={
        hasTotals
          ? translate("crm.companies.totals.both", {
              providers: translate("crm.companies.totals.providers", providers),
              rcm: translate("crm.companies.totals.rcm", rcm),
            })
          : NO_BREAK_SPACE
      }
      actions={
        <>
          <ExportButton exporter={exporter} />
          <Link
            className={cn(buttonVariants())}
            to={createPath({ resource: "companies", type: "create" })}
          >
            <Plus />
            {translate("crm.companies.new")}
          </Link>
        </>
      }
    />
  );
};

const CompanyListContent = () => {
  const { data, error, filterValues, isPending, isPlaceholderData, total } =
    useListContext();
  const { clearCount, clearAllFilters } = useClearAllFilters();
  const hasFilters = Object.keys(filterValues).length > 0;
  // While new filters load, `total` still counts the matches of the previous ones.
  const isLoading = isPending || (isPlaceholderData && total === 0);

  if (!isLoading && total === 0 && !hasFilters) return <CompanyEmpty />;

  return (
    <>
      <CompanyListBar clearCount={clearCount} />
      {isLoading ? (
        <ListSkeleton />
      ) : error && !data ? (
        <CompanyLoadError />
      ) : total === 0 ? (
        <CompanyNoMatch onClear={clearAllFilters} />
      ) : (
        <>
          <CompanyTable />
          <CompanyPager />
        </>
      )}
    </>
  );
};

const CompanyLoadError = () => {
  const translate = useTranslate();
  const { refetch } = useListContext();
  return (
    <AlertBanner
      tone="error"
      action={
        <Button variant="outline" onClick={() => refetch()}>
          <RefreshCw />
          {translate("crm.common.retry")}
        </Button>
      }
    >
      {translate("crm.companies.load_error")}
    </AlertBanner>
  );
};

const CompanyPager = () => {
  const translate = useTranslate();
  const {
    page,
    perPage,
    total = 0,
    hasPreviousPage,
    hasNextPage,
    setPage,
  } = useListContext();

  return (
    <div
      data-region="pager"
      className="flex flex-wrap items-center justify-between gap-3 text-sm leading-[1.45] text-foreground-soft"
    >
      <span>
        {translate("crm.companies.pager.range", {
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
          {translate("crm.companies.pager.previous")}
        </Button>
        <Button
          variant="outline"
          aria-disabled={!hasNextPage}
          onClick={() => hasNextPage && setPage(page + 1)}
        >
          {translate("crm.companies.pager.next")}
        </Button>
      </span>
    </div>
  );
};
