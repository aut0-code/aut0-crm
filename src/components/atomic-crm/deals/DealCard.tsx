import {
  Draggable,
  type DraggableProvided,
  type DraggableStateSnapshot,
} from "@hello-pangea/dnd";
import {
  RecordContextProvider,
  useLocaleState,
  useRedirect,
  useTranslate,
} from "ra-core";
import { Link } from "react-router";
import { ReferenceField } from "@/components/admin/reference-field";
import { cn } from "@/lib/utils";

import { useDateLabel } from "../misc/redesign";
import { AgreementProgressMini } from "../misc/redesign/AgreementProgress";
import { useConfigurationContext } from "../root/ConfigurationContext";
import type { Deal } from "../types";
import {
  formatEstimate,
  getAfterSigning,
  getProgressStep,
  PROGRESS_STEPS,
} from "./dealBoard";
import { getDealEstimate } from "./dealUtils";

const CARD_CLASS =
  "flex scroll-my-2 cursor-pointer flex-col gap-[11px] rounded-[10px] border bg-card p-[14px] text-[13.5px] leading-[1.45] wrap-anywhere text-foreground outline-offset-2 outline-ring transition-shadow duration-150 focus-visible:outline-2 motion-reduce:transition-none";
const RESTING_CARD_CLASS = "shadow-xs hover:shadow-resting";

export const DealCard = ({ deal, index }: { deal: Deal; index: number }) => {
  if (!deal) return null;

  return (
    <Draggable draggableId={String(deal.id)} index={index}>
      {(provided, snapshot) => (
        <DealCardContent provided={provided} snapshot={snapshot} deal={deal} />
      )}
    </Draggable>
  );
};

export const DealCardContent = ({
  provided,
  snapshot,
  deal,
}: {
  provided?: DraggableProvided;
  snapshot?: Pick<DraggableStateSnapshot, "isDragging">;
  deal: Deal;
}) => {
  const redirect = useRedirect();
  const handleClick = () => {
    redirect(`/deals/${deal.id}/show`, undefined, undefined, undefined, {
      _scrollToTop: false,
    });
  };

  return (
    <div
      {...provided?.draggableProps}
      {...provided?.dragHandleProps}
      ref={provided?.innerRef}
      onClick={handleClick}
      className={cn(
        CARD_CLASS,
        snapshot?.isDragging ? "shadow-lifted" : RESTING_CARD_CLASS,
      )}
    >
      <DealCardBody deal={deal} />
    </div>
  );
};

export const DealCardLink = ({ deal }: { deal: Deal }) => (
  <Link
    to={`/deals/${deal.id}/show`}
    data-deal-id={deal.id}
    className={cn(CARD_CLASS, RESTING_CARD_CLASS, "no-underline")}
  >
    <DealCardBody deal={deal} />
  </Link>
);

const DealCardBody = ({ deal }: { deal: Deal }) => (
  <RecordContextProvider value={deal}>
    <div className="flex flex-col gap-0.5">
      <span className="text-[15px] leading-[1.3] font-medium">{deal.name}</span>
      {deal.company_id != null && (
        <span className="min-h-[1.45em] text-muted-foreground">
          <ReferenceField
            source="company_id"
            reference="companies"
            link={false}
          />
        </span>
      )}
    </div>
    <DealProgress deal={deal} />
    <div className="flex flex-wrap justify-between gap-x-2.5 gap-y-1 text-foreground-soft">
      <DealFee deal={deal} />
      <DealTiming deal={deal} />
    </div>
    {deal.stage !== "lost" && <DealEstimateLine deal={deal} />}
    <DealFollowUp deal={deal} />
  </RecordContextProvider>
);

const DealProgress = ({ deal }: { deal: Deal }) => {
  const translate = useTranslate();
  const step = getProgressStep(deal);
  if (!step) return null;

  const current = PROGRESS_STEPS.indexOf(step);
  return (
    <AgreementProgressMini
      stepCount={PROGRESS_STEPS.length}
      current={current}
      label={translate("crm.deals.card.progress", {
        step: translate(`crm.deals.card.steps.${step}`),
        current: current + 1,
        total: PROGRESS_STEPS.length,
      })}
      className="rounded-none border-0 bg-transparent p-0"
    />
  );
};

const DealFee = ({ deal: { fee_percent } }: { deal: Deal }) => {
  const translate = useTranslate();
  const [locale = "en"] = useLocaleState();
  return (
    <span className="font-semibold text-foreground">
      {fee_percent == null
        ? translate("crm.deals.card.fee_not_set")
        : translate("crm.deals.card.fee", {
            fee: fee_percent.toLocaleString(locale, {
              maximumFractionDigits: 2,
            }),
          })}
    </span>
  );
};

const DealTiming = ({ deal }: { deal: Deal }) => {
  const translate = useTranslate();
  const formatDate = useDateLabel();
  const { stage, signed_on, lost_reason, expected_closing_date } = deal;

  if (stage === "lost") return lost_reason && <span>{lost_reason}</span>;
  if (stage === "won") {
    return (
      signed_on && (
        <span>
          {translate("crm.deals.card.signed", {
            date: formatDate(signed_on, { kind: "day" }),
          })}
        </span>
      )
    );
  }
  return (
    expected_closing_date && (
      <span>{formatDate(expected_closing_date, { kind: "day" })}</span>
    )
  );
};

const DealEstimateLine = ({ deal }: { deal: Deal }) => {
  const translate = useTranslate();
  const [locale = "en"] = useLocaleState();
  const { currency } = useConfigurationContext();
  const estimate = getDealEstimate(deal);
  return (
    <span className="text-muted-foreground">
      {estimate == null
        ? translate("crm.deals.card.no_estimate")
        : translate("crm.deals.card.estimate", {
            amount: formatEstimate(estimate, currency, locale),
          })}
    </span>
  );
};

const FOLLOW_UP_KEYS = {
  "needs-onboarding": "crm.deals.card.next_onboarding",
  "waiting-first-use": "crm.deals.card.waiting_first_use",
  "in-use": "crm.deals.card.in_use_since",
} as const;

const DealFollowUp = ({ deal }: { deal: Deal }) => {
  const translate = useTranslate();
  const formatDate = useDateLabel();
  const afterSigning = getAfterSigning(deal);
  if (!afterSigning) return null;

  return (
    <span className="text-chip-green-fg">
      {translate(FOLLOW_UP_KEYS[afterSigning], {
        date:
          deal.first_used_on && formatDate(deal.first_used_on, { kind: "day" }),
      })}
    </span>
  );
};
