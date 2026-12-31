import { Pencil, Plus } from "lucide-react";
import { useGetOne, useTranslate } from "ra-core";
import { Link } from "react-router";

import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { SectionCard } from "../misc/redesign/SectionCard";
import { StatusChip } from "../misc/redesign/StatusChip";
import { useDateLabel } from "../misc/redesign/useDateLabel";
import { useGetSalesName } from "../sales/useGetSalesName";
import type { Company } from "../types";

export const CurrentVendorCard = ({ company }: { company: Company }) => {
  if (company.company_type === "rcm") return null;
  return !company.vendor_arrangement ||
    company.vendor_arrangement === "not_known" ? (
    <UnknownVendorCard company={company} />
  ) : (
    <KnownVendorCard company={company} />
  );
};

const UnknownVendorCard = ({ company }: { company: Company }) => {
  const translate = useTranslate();
  return (
    <SectionCard
      title={translate("resources.companies.vendor.title")}
      data-region="not-known-yet"
    >
      <p className="mt-2 mb-3.5 text-[15px] text-foreground-soft">
        {translate("crm.companies.vendor.not_known")}
      </p>
      <Link
        to={`/companies/${company.id}`}
        className={cn(buttonVariants({ variant: "secondary" }))}
      >
        <Plus aria-hidden />
        {translate("crm.companies.vendor.add")}
      </Link>
    </SectionCard>
  );
};

const KnownVendorCard = ({ company }: { company: Company }) => {
  const translate = useTranslate();
  const { vendor_handles, vendor_type, vendor_known } = company;
  return (
    <SectionCard
      title={translate("resources.companies.vendor.title")}
      action={
        <Link
          to={`/companies/${company.id}`}
          className={cn(buttonVariants({ variant: "secondary" }), "h-8")}
        >
          <Pencil aria-hidden />
          {translate("ra.action.edit")}
        </Link>
      }
      data-region="current-vendor"
    >
      <div className="flex flex-col gap-1.5 pt-3 wrap-anywhere">
        {vendor_handles && (
          <span className="text-[14px] text-muted-foreground">
            {vendor_handles}
          </span>
        )}
        <span className="flex flex-wrap items-center gap-[9px]">
          <VendorName company={company} />
          {vendor_type && (
            <StatusChip
              meaning="tag"
              label={translate(
                `resources.companies.vendor_types.${vendor_type}`,
              )}
            />
          )}
        </span>
        {vendor_known && (
          <span className="text-foreground-soft">{vendor_known}</span>
        )}
        <VendorSource company={company} />
      </div>
      <p className="mt-3.5 border-t pt-3 text-[13.5px] text-muted-foreground">
        {translate("resources.companies.vendor.description")}
      </p>
    </SectionCard>
  );
};

const VendorName = ({ company }: { company: Company }) => {
  const translate = useTranslate();
  const { vendor_arrangement, vendor_company_id, vendor_name } = company;
  const isTracked = vendor_company_id != null;
  const { data: vendorCompany } = useGetOne<Company>(
    "companies",
    { id: vendor_company_id ?? undefined },
    { enabled: isTracked && !vendor_name },
  );
  const name =
    vendor_name ||
    vendorCompany?.name ||
    translate(`resources.companies.vendor_arrangements.${vendor_arrangement}`);

  return (
    <span className="text-[16px] font-semibold">
      {isTracked ? (
        <Link
          to={`/companies/${vendor_company_id}/show`}
          className="text-link hover:underline"
        >
          {name}
        </Link>
      ) : (
        name
      )}
    </span>
  );
};

const VendorSource = ({ company }: { company: Company }) => {
  const formatDate = useDateLabel();
  const recorderName = useGetSalesName(company.vendor_recorded_by ?? undefined);
  const { vendor_source, vendor_learned_on } = company;
  const source = [
    vendor_source,
    vendor_learned_on && formatDate(vendor_learned_on, { kind: "day" }),
    recorderName,
  ]
    .filter(Boolean)
    .join(", ");
  return (
    source && (
      <span className="text-[13.5px] text-muted-foreground">{source}</span>
    )
  );
};
