import { Pencil, Plus } from "lucide-react";
import { useLocaleState, useTranslate } from "ra-core";
import { useRef, useState } from "react";

import { Button } from "@/components/ui/button";

import { SectionCard } from "../misc/redesign/SectionCard";
import { useConfigurationContext } from "../root/ConfigurationContext";
import type { Deal } from "../types";
import { formatEstimate } from "./dealBoard";
import { DealSection } from "./DealSection";
import { getDealEstimate } from "./dealUtils";
import { EstimateDialog } from "./EstimateDialog";

export const EstimateCard = ({ deal }: { deal: Deal }) => {
  const translate = useTranslate();
  const groupRef = useRef<HTMLDivElement>(null);
  const [isEditing, setIsEditing] = useState(false);
  const estimate = getDealEstimate(deal);
  const onEdit = deal.archived_at ? undefined : () => setIsEditing(true);

  return (
    <div
      ref={groupRef}
      role="group"
      aria-label={translate("crm.deals.sheet.estimate.title")}
      tabIndex={-1}
      className="outline-none"
    >
      {estimate == null ? (
        <MissingEstimateCard onAdd={onEdit} />
      ) : (
        <YearlyEstimate deal={deal} estimate={estimate} onEdit={onEdit} />
      )}
      <EstimateDialog
        deal={deal}
        isOpen={isEditing}
        onOpenChange={setIsEditing}
        savedFocusRef={groupRef}
      />
    </div>
  );
};

const YearlyEstimate = ({
  deal,
  estimate,
  onEdit,
}: {
  deal: Deal;
  estimate: number;
  onEdit?: () => void;
}) => {
  const translate = useTranslate();
  const [locale = "en"] = useLocaleState();
  const { currency } = useConfigurationContext();
  return (
    <DealSection
      region="estimated-fees"
      title={translate("crm.deals.sheet.estimate.title")}
      action={
        onEdit && (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="gap-[7px] px-3.5 leading-none"
            onClick={onEdit}
          >
            <Pencil aria-hidden />
            {translate("crm.deals.sheet.estimate.edit")}
          </Button>
        )
      }
    >
      <div className="mt-2.5 flex flex-col gap-3.5 rounded-xl bg-muted p-4">
        <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
          <span className="text-[24px] font-semibold tracking-[-0.01em]">
            {translate("crm.deals.sheet.estimate.yearly", {
              amount: formatEstimate(estimate, currency, locale),
            })}
          </span>
          <span className="text-[14px] text-foreground-soft">
            {translate("crm.deals.sheet.estimate.forecast")}
          </span>
        </div>
        <EstimateFigures deal={deal} />
      </div>
    </DealSection>
  );
};

const EstimateFigures = ({ deal }: { deal: Deal }) => {
  const translate = useTranslate();
  const [locale = "en"] = useLocaleState();
  const { currency } = useConfigurationContext();
  const { cases_per_month, win_rate_percent, average_award, fee_percent } =
    deal;
  if (
    cases_per_month == null ||
    win_rate_percent == null ||
    average_award == null ||
    fee_percent == null
  )
    return null;

  const formatPercent = (percent: number) =>
    (percent / 100).toLocaleString(locale, {
      style: "percent",
      maximumFractionDigits: 2,
    });

  return (
    <dl className="flex flex-wrap gap-3">
      <Figure
        label={translate("crm.deals.sheet.estimate.cases")}
        value={cases_per_month.toLocaleString(locale)}
      />
      <Figure
        label={translate("crm.deals.sheet.estimate.win_rate")}
        value={formatPercent(win_rate_percent)}
      />
      <Figure
        label={translate("crm.deals.sheet.estimate.average_award")}
        value={average_award.toLocaleString(locale, {
          style: "currency",
          currency,
          currencyDisplay: "narrowSymbol",
          minimumFractionDigits: Number.isInteger(average_award)
            ? 0
            : undefined,
        })}
      />
      <Figure
        label={translate("crm.deals.sheet.estimate.fee")}
        value={formatPercent(fee_percent)}
      />
    </dl>
  );
};

const Figure = ({ label, value }: { label: string; value: string }) => (
  <div className="flex flex-[1_1_104px] flex-col-reverse gap-0.5">
    <dt className="text-[13.5px] text-muted-foreground">{label}</dt>
    <dd className="text-[17px] font-semibold tabular-nums">{value}</dd>
  </div>
);

const MissingEstimateCard = ({ onAdd }: { onAdd?: () => void }) => {
  const translate = useTranslate();
  return (
    <SectionCard
      title={translate("crm.deals.sheet.estimate.title")}
      data-region="not-enough-to-estimate-yet"
    >
      <p className="mt-2 mb-3.5 text-[15px] text-foreground-soft">
        {translate("crm.deals.sheet.estimate.missing")}
      </p>
      {onAdd && (
        <Button type="button" variant="secondary" onClick={onAdd}>
          <Plus aria-hidden />
          {translate("crm.deals.sheet.estimate.add")}
        </Button>
      )}
    </SectionCard>
  );
};
