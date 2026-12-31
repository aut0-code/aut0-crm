import { Archive, MoreHorizontal, X } from "lucide-react";
import {
  useGetOne,
  useNotify,
  useRedirect,
  useRefresh,
  useTranslate,
  useUpdate,
} from "ra-core";
import { Link } from "react-router";
import { EditButton } from "@/components/admin/edit-button";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SheetClose, SheetTitle } from "@/components/ui/sheet";

import { CompanyAvatar } from "../companies/CompanyAvatar";
import { useConfigurationContext } from "../root/ConfigurationContext";
import type { Company, Deal } from "../types";
import { MONTHS_PER_YEAR } from "./dealUtils";

export const DealSheetHeader = ({ deal }: { deal?: Deal }) => {
  const translate = useTranslate();
  return (
    <header
      data-region="sheet-header"
      className="flex shrink-0 flex-col gap-3.5 border-b px-4 pt-[22px] pb-5 md:px-7"
    >
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          {deal?.company_id != null && <DealCompany id={deal.company_id} />}
        </div>
        <div className="flex shrink-0 gap-1">
          {deal && !deal.archived_at && (
            <>
              <EditButton record={deal} />
              <DealActionsMenu deal={deal} />
            </>
          )}
          <SheetClose
            render={
              <Button
                variant="ghost"
                size="icon"
                aria-label={translate("crm.deals.sheet.close")}
              />
            }
          >
            <X />
          </SheetClose>
        </div>
      </div>
      {deal ? (
        <div className="flex items-baseline justify-between gap-4">
          <SheetTitle
            render={<h1 />}
            className="min-w-0 text-[26px] leading-[1.2] tracking-[-0.02em] wrap-anywhere"
          >
            {deal.name}
          </SheetTitle>
          <DealTerms deal={deal} />
        </div>
      ) : (
        <SheetTitle className="sr-only">
          {translate("resources.deals.name", { smart_count: 1 })}
        </SheetTitle>
      )}
    </header>
  );
};

const DealCompany = ({ id }: { id: NonNullable<Deal["company_id"]> }) => {
  const { companySectors } = useConfigurationContext();
  const { data: company } = useGetOne<Company>("companies", { id });
  if (!company) return null;
  const sector =
    companySectors.find(({ value }) => value === company.sector)?.label ??
    company.sector;

  return (
    <Link
      to={`/companies/${company.id}/show`}
      className="flex items-center gap-[11px]"
    >
      <span aria-hidden className="flex shrink-0">
        <CompanyAvatar record={company} width={36} />
      </span>
      <span className="flex min-w-0 flex-col gap-px">
        <span className="truncate font-medium">{company.name}</span>
        {sector && (
          <span className="truncate text-[13.5px] text-muted-foreground">
            {sector}
          </span>
        )}
      </span>
    </Link>
  );
};

const DealTerms = ({ deal }: { deal: Deal }) => {
  const translate = useTranslate();
  const { fee_percent: percent, term_months: months } = deal;
  if (percent == null && months == null) return null;

  return (
    <div className="flex shrink-0 flex-col items-end whitespace-nowrap">
      {percent != null && (
        <span className="text-xl leading-tight font-semibold">
          {translate("crm.deals.sheet.fee", { percent })}
        </span>
      )}
      {months != null && (
        <span className="text-sm leading-[1.45] text-muted-foreground">
          {months % MONTHS_PER_YEAR === 0
            ? translate("crm.deals.sheet.term_years", {
                smart_count: months / MONTHS_PER_YEAR,
              })
            : translate("crm.deals.sheet.term_months", { smart_count: months })}
        </span>
      )}
    </div>
  );
};

const DealActionsMenu = ({ deal }: { deal: Deal }) => {
  const translate = useTranslate();
  const [update] = useUpdate();
  const redirect = useRedirect();
  const notify = useNotify();
  const refresh = useRefresh();
  const archive = () => {
    update(
      "deals",
      {
        id: deal.id,
        data: { archived_at: new Date().toISOString() },
        previousData: deal,
      },
      {
        onSuccess: () => {
          redirect("list", "deals");
          notify("resources.deals.archived.success", {
            type: "info",
            undoable: false,
          });
          refresh();
        },
        onError: () => {
          notify("resources.deals.archived.error", {
            type: "error",
          });
        },
      },
    );
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon"
            aria-label={translate("crm.deals.sheet.more_actions")}
          />
        }
      >
        <MoreHorizontal />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onClick={archive}>
          <Archive />
          {translate("resources.deals.archived.action")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
