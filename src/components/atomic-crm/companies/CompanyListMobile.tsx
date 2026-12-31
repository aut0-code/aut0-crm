import { Building2, RefreshCw } from "lucide-react";
import { InfiniteListBase, useListContext, useTranslate } from "ra-core";
import { Link } from "react-router";
import { Button } from "@/components/ui/button";

import { MobileContent } from "../layout/MobileContent";
import MobileHeader from "../layout/MobileHeader";
import { InfinitePagination } from "../misc/InfinitePagination";
import { AlertBanner, EmptyState, ListSkeleton } from "../misc/redesign";
import type { Company } from "../types";
import { CompanyAvatar } from "./CompanyAvatar";

const queryOptions = {
  onError: () => {
    /* Disable error notification as the list shows the error */
  },
};

export const CompanyListMobile = () => {
  const translate = useTranslate();
  return (
    // Phones have no company filters, so the list must not take over the ones
    // that the desktop list saves in the store or in the URL.
    <InfiniteListBase
      perPage={25}
      sort={{ field: "name", order: "ASC" }}
      disableSyncWithLocation
      queryOptions={queryOptions}
    >
      <MobileHeader>
        <h1 className="text-xl font-semibold">
          {translate("resources.companies.name", { smart_count: 2 })}
        </h1>
      </MobileHeader>
      <MobileContent>
        <CompanyRows />
      </MobileContent>
    </InfiniteListBase>
  );
};

const CompanyRows = () => {
  const translate = useTranslate();
  const { data, error, isPending, refetch } = useListContext<Company>();

  if (isPending) return <ListSkeleton />;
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
    return (
      <EmptyState
        icon={Building2}
        title={translate("resources.companies.empty.title")}
        description={translate("resources.companies.empty.description")}
      />
    );
  }
  return (
    <>
      <ul>
        {data.map((company) => (
          <li key={company.id}>
            <CompanyRow company={company} />
          </li>
        ))}
      </ul>
      {!error && <InfinitePagination />}
    </>
  );
};

const CompanyRow = ({ company }: { company: Company }) => {
  const translate = useTranslate();
  const type =
    company.company_type &&
    translate(`resources.companies.company_types.${company.company_type}`);
  const place = [company.city, company.state_abbr].filter(Boolean).join(", ");
  return (
    <Link
      to={`/companies/${company.id}/show`}
      className="flex items-center gap-4 py-2 transition-colors hover:bg-muted"
    >
      <CompanyAvatar record={company} />
      <span className="flex min-w-0 flex-col">
        <span className="font-medium">{company.name}</span>
        <span className="text-sm text-muted-foreground">
          {[type, place].filter(Boolean).join(" · ")}
        </span>
      </span>
    </Link>
  );
};
