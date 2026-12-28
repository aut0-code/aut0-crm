import { useTranslate } from "ra-core";
import { useId, type ReactNode } from "react";

import type { Deal } from "../types";
import { formatISODateString } from "./dealUtils";

export const DealOutcome = ({ deal }: { deal: Deal }) => {
  if (deal.stage === "won") {
    return (
      <>
        <div className="flex flex-wrap gap-8 m-4">
          <OutcomeDate source="signed_on" value={deal.signed_on} />
          <OutcomeDate source="onboarded_on" value={deal.onboarded_on} />
          <OutcomeDate source="first_used_on" value={deal.first_used_on} />
        </div>
        <OutcomeText
          source="signature_evidence"
          value={deal.signature_evidence}
        />
      </>
    );
  }
  if (deal.stage === "lost") {
    return <OutcomeText source="lost_reason" value={deal.lost_reason} />;
  }
  return null;
};

interface OutcomeProps {
  source: keyof Deal;
  value?: string | null;
}

const OutcomeField = ({
  source,
  className,
  children,
}: {
  source: keyof Deal;
  className?: string;
  children: ReactNode;
}) => {
  const translate = useTranslate();
  const labelId = useId();
  return (
    <div role="group" aria-labelledby={labelId} className={className}>
      <span
        id={labelId}
        className="text-xs text-muted-foreground tracking-wide"
      >
        {translate(`resources.deals.fields.${source}`)}
      </span>
      {children}
    </div>
  );
};

const OutcomeDate = ({ source, value }: OutcomeProps) => {
  const translate = useTranslate();
  return (
    <OutcomeField source={source}>
      <p className="text-sm">
        {value
          ? formatISODateString(value)
          : translate("resources.deals.not_yet")}
      </p>
    </OutcomeField>
  );
};

const OutcomeText = ({ source, value }: OutcomeProps) => (
  <OutcomeField
    source={source}
    className="m-4 whitespace-pre-line wrap-anywhere"
  >
    <p className="text-sm leading-6">{value}</p>
  </OutcomeField>
);
