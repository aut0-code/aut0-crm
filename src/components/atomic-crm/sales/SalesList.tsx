import { Plus, RotateCcw, SearchX } from "lucide-react";
import {
  FilterLiveForm,
  ListBase,
  useCreatePath,
  useListContext,
  useTranslate,
} from "ra-core";
import { Link } from "react-router";
import { ExportButton } from "@/components/admin/export-button";
import { ListPagination } from "@/components/admin/list-pagination";
import { SearchInput } from "@/components/admin/search-input";
import { SortButton } from "@/components/admin/sort-button";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { AlertBanner } from "../misc/redesign/AlertBanner";
import { EmptyState } from "../misc/redesign/EmptyState";
import { ListSkeleton } from "../misc/redesign/ListSkeleton";
import { PageTitle } from "../misc/redesign/PageTitle";
import { StatusChip } from "../misc/redesign/StatusChip";
import { TableShell } from "../misc/redesign/TableShell";
import type { Sale } from "../types";

const SORT_FIELDS = ["first_name", "last_name", "email"];

export function SalesList() {
  return (
    <ListBase sort={{ field: "first_name", order: "ASC" }}>
      <SalesListLayout />
    </ListBase>
  );
}

const SalesListLayout = () => {
  const translate = useTranslate();
  const createPath = useCreatePath();
  return (
    <div className="flex flex-col gap-6">
      <PageTitle
        title={translate("resources.sales.name", { smart_count: 2 })}
        actions={
          <>
            <SortButton fields={SORT_FIELDS} />
            <ExportButton />
            <Link
              to={createPath({ resource: "sales", type: "create" })}
              className={cn(buttonVariants())}
            >
              <Plus />
              {translate("resources.sales.action.new")}
            </Link>
          </>
        }
      />
      <div className="flex flex-col gap-4">
        <div className="max-w-72">
          <FilterLiveForm>
            <SearchInput source="q" />
          </FilterLiveForm>
        </div>
        <SalesListContent />
        <ListPagination />
      </div>
    </div>
  );
};

const SalesListContent = () => {
  const translate = useTranslate();
  const { data, error, isPending, refetch } = useListContext<Sale>();
  const usersLabel = translate("resources.sales.name", { smart_count: 2 });

  if (isPending)
    return <ListSkeleton aria-label={translate("crm.common.loading")} />;
  if (error && !data)
    return (
      <AlertBanner
        tone="error"
        action={
          <Button type="button" variant="secondary" onClick={() => refetch()}>
            <RotateCcw />
            {translate("crm.common.retry")}
          </Button>
        }
      >
        {translate("crm.settings.access.errors.load")}
      </AlertBanner>
    );
  if (!data?.length)
    return (
      <EmptyState
        icon={SearchX}
        title={translate("crm.search.empty")}
        description={translate("ra.navigation.no_filtered_results", {
          name: usersLabel,
        })}
      />
    );

  return (
    <TableShell
      label={usersLabel}
      columns={[
        {
          id: "name",
          header: translate("resources.sales.name", { smart_count: 1 }),
        },
        { id: "email", header: translate("resources.sales.fields.email") },
        { id: "options", header: null, width: "200px" },
      ]}
    >
      {data.map((sale) => (
        <SalesRow key={sale.id} sale={sale} />
      ))}
    </TableShell>
  );
};

const SalesRow = ({ sale }: { sale: Sale }) => {
  const translate = useTranslate();
  const createPath = useCreatePath();
  const name = `${sale.first_name} ${sale.last_name}`.trim() || sale.email;
  return (
    <tr>
      <th scope="row">
        <Link
          to={createPath({ resource: "sales", type: "edit", id: sale.id })}
          className="font-medium wrap-anywhere hover:underline"
        >
          {name}
        </Link>
      </th>
      <td className="wrap-anywhere">{sale.email}</td>
      <td>
        <div className="flex flex-wrap gap-2">
          {sale.administrator && (
            <StatusChip
              meaning="tag"
              label={translate("resources.sales.fields.administrator")}
            />
          )}
          {sale.disabled && (
            <StatusChip
              meaning="rejected"
              label={translate("resources.sales.fields.disabled")}
            />
          )}
        </div>
      </td>
    </tr>
  );
};
