import { useGetOne, useLocaleState, useTranslate } from "ra-core";

import { Badge } from "@/components/ui/badge";

import { useDateLabel } from "../misc/redesign";
import { DetailItem, DetailList } from "../misc/redesign/DetailList";
import { StatusChip } from "../misc/redesign/StatusChip";
import { useConfigurationContext } from "../root/ConfigurationContext";
import { useGetSalesName } from "../sales/useGetSalesName";
import type { Company, Deal } from "../types";
import { DealSection } from "./DealSection";
import {
  findCategoryLabel,
  isISODateString,
  isPastISODateString,
} from "./dealUtils";

const MONTHS_PER_YEAR = 12;

export const DealDetails = ({ deal }: { deal: Deal }) => {
  const translate = useTranslate();
  const accountManager = useGetSalesName(deal.sales_id ?? undefined);

  return (
    <DealSection
      region="details"
      title={translate("crm.deals.sheet.details.title")}
    >
      <DetailList>
        <DetailItem label={translate("crm.deals.sheet.details.fee")}>
          <Fee percent={deal.fee_percent} />
        </DetailItem>
        <DetailItem label={translate("crm.deals.sheet.details.term")}>
          <Term months={deal.term_months} />
        </DetailItem>
        <DetailItem
          label={translate("crm.deals.sheet.details.expected_closing")}
        >
          <ExpectedClosing date={deal.expected_closing_date} />
        </DetailItem>
        <UpAgainst companyId={deal.company_id} />
        <DetailItem label={translate("resources.deals.fields.categories")}>
          <Categories values={deal.categories} />
        </DetailItem>
        <DetailItem label={translate("crm.common.account_manager")}>
          {deal.sales_id == null
            ? translate("crm.deals.sheet.details.no_account_manager")
            : accountManager}
        </DetailItem>
        {deal.description && (
          <DetailItem label={translate("resources.deals.fields.description")}>
            <span className="whitespace-pre-line">{deal.description}</span>
          </DetailItem>
        )}
      </DetailList>
    </DealSection>
  );
};

const Fee = ({ percent }: { percent: Deal["fee_percent"] }) => {
  const translate = useTranslate();
  const [locale = "en"] = useLocaleState();
  if (percent == null) return translate("crm.deals.card.fee_not_set");
  return translate("crm.deals.sheet.details.fee_value", {
    percent: percent.toLocaleString(locale, { maximumFractionDigits: 2 }),
  });
};

const Term = ({ months }: { months: Deal["term_months"] }) => {
  const translate = useTranslate();
  if (months == null) return translate("crm.deals.sheet.details.term_not_set");
  return months % MONTHS_PER_YEAR === 0
    ? translate("crm.deals.sheet.details.term_years", {
        smart_count: months / MONTHS_PER_YEAR,
      })
    : translate("crm.deals.sheet.details.term_months", { smart_count: months });
};

const ExpectedClosing = ({ date }: { date?: string | null }) => {
  const translate = useTranslate();
  const formatDate = useDateLabel();
  if (date == null) return translate("resources.deals.no_closing_date");
  if (!isISODateString(date)) return translate("resources.deals.invalid_date");
  return (
    <>
      {isPastISODateString(date) && (
        <Badge variant="destructive" className="mr-2">
          {translate("crm.common.past")}
        </Badge>
      )}
      <span>{formatDate(date, { kind: "weekday" })}</span>
    </>
  );
};

const UpAgainst = ({ companyId }: { companyId: Deal["company_id"] }) => {
  const translate = useTranslate();
  const { data: company } = useGetOne<Company>(
    "companies",
    { id: companyId! },
    { enabled: companyId != null },
  );
  const isUnread = companyId != null && !company;
  if (isUnread || company?.company_type === "rcm") return null;

  return (
    <DetailItem label={translate("crm.deals.sheet.details.up_against")}>
      {(company && getOutsideVendor(company)) ??
        translate(
          `resources.companies.vendor_arrangements.${
            company?.vendor_arrangement === "in_house"
              ? "in_house"
              : "not_known"
          }`,
        )}
    </DetailItem>
  );
};

const getOutsideVendor = ({
  vendor_arrangement,
  vendor_name,
  vendor_handles,
}: Company) =>
  vendor_arrangement === "outside_vendor" && vendor_name
    ? [vendor_name, vendor_handles].filter(Boolean).join(", ")
    : null;

const Categories = ({ values }: { values?: string[] | null }) => {
  const translate = useTranslate();
  const { dealCategories } = useConfigurationContext();
  if (!values?.length) {
    return translate("crm.deals.sheet.details.no_categories");
  }
  return (
    <span className="flex flex-wrap justify-end gap-1.5">
      {values.map((value) => (
        <StatusChip
          key={value}
          meaning="tag"
          label={findCategoryLabel(dealCategories, value)}
        />
      ))}
    </span>
  );
};
