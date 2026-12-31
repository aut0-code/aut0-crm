import { Building2, Link2, RefreshCw } from "lucide-react";
import {
  FilterLiveForm,
  InfiniteListBase,
  RecordContextProvider,
  useListContext,
  useTranslate,
} from "ra-core";
import { Link } from "react-router";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { MobileContent } from "../layout/MobileContent";
import MobileHeader from "../layout/MobileHeader";
import { InfinitePagination } from "../misc/InfinitePagination";
import { AlertBanner, EmptyState, ListSkeleton } from "../misc/redesign";
import { ResponsiveFilters } from "../misc/ResponsiveFilters";
import { useClearAllFilters } from "../misc/useClearAllFilters";
import type { Company } from "../types";
import { CompanyAvatar } from "./CompanyAvatar";
import { CompanyNoMatch } from "./CompanyEmpty";
import { SearchField, TypeSwitch } from "./CompanyListBar";
import { CompanyFilterGroups } from "./CompanyListFilter";
import { CurrentVendor, TypePill } from "./CompanyTable";
import { companyLocation, useSectorLabel } from "./companyWording";
import { useReturnToPlace } from "./useReturnToPlace";

const TILE_SIZE = 42;
const FILTERS_OUTSIDE_SHEET = ["company_type"];

const SIDE_FILTER_COLORS_ON_SHEET = cn(
  "[--side-text:var(--foreground)] [--side-label:var(--muted-foreground)] [--side-strong:var(--foreground)]",
  "[--side-accent:var(--link)] [--side-active:var(--muted)] [--side-hover:var(--accent)]",
  "[--side-control:var(--card)] [--side-control-border:var(--input)]",
);

const queryOptions = {
  onError: () => {
    /* Disable error notification as the list shows the error */
  },
};

export const CompanyListMobile = () => (
  // React Router scrolls to the top on every URL change, so filters kept in the URL
  // would lose the restored scroll position on return.
  <InfiniteListBase
    perPage={25}
    sort={{ field: "name", order: "ASC" }}
    storeKey="companies.phone"
    disableSyncWithLocation
    queryOptions={queryOptions}
  >
    <CompanyListLayoutMobile />
  </InfiniteListBase>
);

const CompanyListLayoutMobile = () => {
  const translate = useTranslate();
  const { clearCount, clearAllFilters } = useClearAllFilters();

  return (
    <>
      <MobileHeader>
        <h1 className="flex-1 text-[21px] font-semibold tracking-[-0.01em]">
          {translate("crm.companies.title")}
        </h1>
        <ResponsiveFilters
          key={clearCount}
          outsideFilters={FILTERS_OUTSIDE_SHEET}
        >
          <CompanySheetFilters />
        </ResponsiveFilters>
      </MobileHeader>
      <MobileContent>
        <div className="flex flex-col gap-4">
          <div className="flex">
            <TypeSwitch size="phone" />
          </div>
          <CompanyRows onClearFilters={clearAllFilters} />
        </div>
      </MobileContent>
    </>
  );
};

const CompanySheetFilters = () => (
  <div
    className={cn(
      "flex flex-col gap-4 [&_button]:min-h-11 [&_input]:h-11",
      SIDE_FILTER_COLORS_ON_SHEET,
    )}
  >
    <FilterLiveForm>
      <SearchField />
    </FilterLiveForm>
    <CompanyFilterGroups />
  </div>
);

const CompanyRows = ({ onClearFilters }: { onClearFilters: () => void }) => {
  const translate = useTranslate();
  const { data, error, filterValues, isPending, isPlaceholderData, refetch } =
    useListContext<Company>();

  const isAwaitingFirstMatches =
    isPending || (isPlaceholderData && !data?.length);
  const savePlace = useReturnToPlace(!isAwaitingFirstMatches);

  if (isAwaitingFirstMatches) return <ListSkeleton />;
  if (error && !data) {
    return (
      <AlertBanner
        tone="error"
        action={
          <Button type="button" variant="secondary" onClick={() => refetch()}>
            <RefreshCw aria-hidden />
            {translate("crm.common.retry")}
          </Button>
        }
      >
        {translate("crm.companies.load_error")}
      </AlertBanner>
    );
  }
  if (!data.length) {
    return Object.keys(filterValues).length > 0 ? (
      <CompanyNoMatch onClear={onClearFilters} />
    ) : (
      <EmptyState
        icon={Building2}
        title={translate("resources.companies.empty.title")}
        description={translate("resources.companies.empty.description")}
      />
    );
  }
  return (
    <div>
      <ul className="-mx-4 border-t">
        {data.map((company) => (
          <RecordContextProvider key={company.id} value={company}>
            <li className="border-b">
              <CompanyRow company={company} onOpen={savePlace} />
            </li>
          </RecordContextProvider>
        ))}
      </ul>
      {!error && <InfinitePagination />}
    </div>
  );
};

const CompanyRow = ({
  company,
  onOpen,
}: {
  company: Company;
  onOpen: () => void;
}) => {
  const translate = useTranslate();
  const sector = useSectorLabel(company);
  const details = [sector, companyLocation(company)].filter(Boolean);

  return (
    <Link
      to={`/companies/${company.id}/show`}
      onClick={onOpen}
      className="flex gap-3 bg-card px-4 py-[13px] text-[15px] leading-[1.45] text-foreground no-underline transition-colors hover:bg-accent"
    >
      <span aria-hidden className="flex shrink-0 self-start">
        <CompanyAvatar width={TILE_SIZE} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-[7px]">
        <span className="flex flex-col gap-px">
          <span className="font-medium">{company.name}</span>
          {details.length > 0 && (
            <span className="text-[13.5px] text-muted-foreground">
              {details.join(" · ")}
            </span>
          )}
        </span>
        <span className="flex flex-wrap items-center gap-1.5">
          <TypePill type={company.company_type ?? "provider"} />
          <span className="flex min-w-0 items-center gap-[5px] text-[13.5px]">
            <Link2
              aria-hidden
              size={13}
              strokeWidth={2}
              className="shrink-0 text-muted-foreground"
            />
            <span className="sr-only">
              {translate("resources.companies.vendor.title")}
            </span>
            <span className="min-w-0">
              <CurrentVendor company={company} />
            </span>
          </span>
        </span>
      </span>
    </Link>
  );
};
