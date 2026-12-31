import { Pencil, Plus } from "lucide-react";
import { useTranslate } from "ra-core";
import { useRef, useState } from "react";
import { Link } from "react-router";

import { Button } from "@/components/ui/button";

import { SectionCard } from "../misc/redesign/SectionCard";
import { StatusChip } from "../misc/redesign/StatusChip";
import { useDateLabel } from "../misc/redesign/useDateLabel";
import { useGetSalesName } from "../sales/useGetSalesName";
import type { Company } from "../types";
import { useVendorName } from "./companyWording";
import { CurrentVendorDialog } from "./CurrentVendorDialog";

export const CurrentVendorCard = ({ company }: { company: Company }) =>
  company.company_type === "rcm" ? null : <ProviderVendor company={company} />;

const ProviderVendor = ({ company }: { company: Company }) => {
  const translate = useTranslate();
  const groupRef = useRef<HTMLDivElement>(null);
  const [isEditing, setIsEditing] = useState(false);
  const onEdit = () => setIsEditing(true);

  return (
    <div
      ref={groupRef}
      role="group"
      aria-label={translate("resources.companies.vendor.title")}
      tabIndex={-1}
      className="outline-none"
    >
      {!company.vendor_arrangement ||
      company.vendor_arrangement === "not_known" ? (
        <UnknownVendorCard onAdd={onEdit} />
      ) : (
        <KnownVendorCard company={company} onEdit={onEdit} />
      )}
      <CurrentVendorDialog
        company={company}
        isOpen={isEditing}
        onOpenChange={setIsEditing}
        savedFocusRef={groupRef}
      />
    </div>
  );
};

const UnknownVendorCard = ({ onAdd }: { onAdd: () => void }) => {
  const translate = useTranslate();
  return (
    <SectionCard
      title={translate("resources.companies.vendor.title")}
      data-region="not-known-yet"
    >
      <p className="mt-2 mb-3.5 text-[15px] text-foreground-soft">
        {translate("crm.companies.vendor.not_known")}
      </p>
      <Button type="button" variant="secondary" onClick={onAdd}>
        <Plus aria-hidden />
        {translate("crm.companies.vendor.add")}
      </Button>
    </SectionCard>
  );
};

const KnownVendorCard = ({
  company,
  onEdit,
}: {
  company: Company;
  onEdit: () => void;
}) => {
  const translate = useTranslate();
  const { vendor_handles, vendor_type, vendor_known } = company;
  return (
    <SectionCard
      title={translate("resources.companies.vendor.title")}
      action={
        <Button
          type="button"
          variant="secondary"
          className="h-8"
          onClick={onEdit}
        >
          <Pencil aria-hidden />
          {translate("ra.action.edit")}
        </Button>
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
  const { vendor_company_id } = company;
  const name = useVendorName(company);

  return (
    <span className="text-[16px] font-semibold">
      {vendor_company_id != null ? (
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
