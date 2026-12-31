import { useTranslate } from "ra-core";
import { useId, useRef } from "react";

import { useDateLabel } from "../misc/redesign";
import { AgreementProgress } from "../misc/redesign/AgreementProgress";
import type { Deal } from "../types";
import { getAgreementSteps } from "./dealBoard";
import { DealStageActions } from "./DealStageActions";

export const DealOutcome = ({ deal }: { deal: Deal }) => {
  const translate = useTranslate();
  const formatDate = useDateLabel();
  const progressRef = useRef<HTMLDivElement>(null);
  const { steps, current } = getAgreementSteps(deal);

  const getDetail = (date: string | null | undefined, index: number) => {
    if (date) return formatDate(date, { kind: "day" });
    return index === current && translate("crm.deals.sheet.progress.now");
  };

  return (
    <section
      data-region="agreement-progress"
      className="m-4 flex flex-col gap-[18px]"
    >
      <AgreementProgress
        ref={progressRef}
        role="group"
        aria-label={translate("crm.deals.sheet.progress.label")}
        tabIndex={-1}
        steps={steps.map(({ key, date }, index) => ({
          key,
          label: translate(`crm.deals.card.steps.${key}`),
          detail: getDetail(date, index),
        }))}
        current={current}
        className="rounded-none border-0 bg-transparent p-0"
      />
      {deal.stage === "won" && (
        <OutcomeText
          source="signature_evidence"
          value={deal.signature_evidence}
        />
      )}
      {deal.stage === "lost" && (
        <OutcomeText source="lost_reason" value={deal.lost_reason} />
      )}
      <DealStageActions deal={deal} progressRef={progressRef} />
    </section>
  );
};

const OutcomeText = ({
  source,
  value,
}: {
  source: "signature_evidence" | "lost_reason";
  value?: string | null;
}) => {
  const translate = useTranslate();
  const labelId = useId();
  return (
    <div
      role="group"
      aria-labelledby={labelId}
      className="whitespace-pre-line wrap-anywhere"
    >
      <span
        id={labelId}
        className="text-xs text-muted-foreground tracking-wide"
      >
        {translate(`resources.deals.fields.${source}`)}
      </span>
      <p className="text-sm leading-6">{value}</p>
    </div>
  );
};
