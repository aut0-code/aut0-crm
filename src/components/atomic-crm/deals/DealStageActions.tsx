import { useMutation } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { useNotify, useRefresh, useTranslate, useUpdate } from "ra-core";
import { useState, type RefObject } from "react";

import { DateInput } from "@/components/admin/date-input";
import { Button } from "@/components/ui/button";
import { Dialog, DialogTrigger } from "@/components/ui/dialog";

import {
  isSupabaseBackend,
  useRejectExpiredSession,
} from "../companies/useAccountLinks";
import {
  getAdoptionDateErrorKey,
  getDealStageErrorKey,
  moveDealStage,
  type DealStageMove,
} from "../providers/supabase/deal-pipeline";
import { validateRequired } from "../misc/validateRequired";
import type { Deal } from "../types";
import { CloseDealContent } from "./CloseDealContent";
import { getAfterSigning } from "./dealBoard";
import { DealActionContent, DealActionError } from "./DealDialog";
import { getToday, isISODateString } from "./dealUtils";
import { getNextStages } from "./stages";

const validateISODate = (value: string) =>
  isISODateString(value) ? undefined : "crm.deals.sheet.progress.date_invalid";

const validateNotFuture = (value: string) =>
  value > getToday() ? "crm.deals.sheet.progress.future_date" : undefined;

const validateAdoptionDate = [
  validateRequired,
  validateISODate,
  validateNotFuture,
];

const useMoveStage = (deal: Deal, onMoved: () => void) => {
  const notify = useNotify();
  const refresh = useRefresh();
  const rejectExpiredSession = useRejectExpiredSession();
  return useMutation({
    mutationFn: (move: DealStageMove) =>
      moveDealStage(deal, move).catch(rejectExpiredSession),
    onSuccess: () => {
      onMoved();
      notify("resources.deals.stage_actions.updated", { type: "info" });
      refresh();
    },
  });
};

type ProgressRef = RefObject<HTMLElement | null>;

export const DealStageActions = ({
  deal,
  progressRef,
}: {
  deal: Deal;
  progressRef: ProgressRef;
}) => {
  if (deal.archived_at) return null;
  if (deal.stage === "won") {
    return <AdoptionAction deal={deal} progressRef={progressRef} />;
  }
  return isSupabaseBackend() ? (
    <StageMoves deal={deal} progressRef={progressRef} />
  ) : null;
};

const StageMoves = ({
  deal,
  progressRef,
}: {
  deal: Deal;
  progressRef: ProgressRef;
}) => {
  const translate = useTranslate();
  const nextStages = getNextStages(deal.stage);
  if (!nextStages.length) return null;

  return (
    <>
      <div className="flex flex-wrap gap-2">
        {nextStages.includes("in-discussion") && (
          <StartDiscussionButton deal={deal} progressRef={progressRef} />
        )}
        {nextStages.includes("won") && (
          <CloseDealButton deal={deal} progressRef={progressRef} stage="won" />
        )}
        {nextStages.includes("lost") && (
          <CloseDealButton deal={deal} progressRef={progressRef} stage="lost" />
        )}
      </div>
      <p className="text-[14px] text-muted-foreground">
        {translate("crm.deals.sheet.progress.rule")}
      </p>
    </>
  );
};

const StartDiscussionButton = ({
  deal,
  progressRef,
}: {
  deal: Deal;
  progressRef: ProgressRef;
}) => {
  const translate = useTranslate();
  const { error, isPending, mutate } = useMoveStage(deal, () =>
    progressRef.current?.focus(),
  );
  return (
    <>
      <Button
        type="button"
        size="lg"
        disabled={isPending}
        focusableWhenDisabled
        onClick={() => mutate({ stage: "in-discussion" })}
      >
        {translate("resources.deals.stage_actions.start_discussion")}
      </Button>
      <DealActionError
        message={error ? getDealStageErrorKey(error) : undefined}
      />
    </>
  );
};

const CloseDealButton = ({
  deal,
  progressRef,
  stage,
}: {
  deal: Deal;
  progressRef: ProgressRef;
  stage: "won" | "lost";
}) => {
  const translate = useTranslate();
  const [isOpen, setIsOpen] = useState(false);
  const [openedAt, setOpenedAt] = useState(() => new Date());
  const { error, isPending, isSuccess, mutate, reset } = useMoveStage(
    deal,
    () => setIsOpen(false),
  );

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        setIsOpen(open);
        if (!open) return;
        setOpenedAt(new Date());
        reset();
      }}
    >
      <DialogTrigger
        render={
          <Button
            type="button"
            size="lg"
            variant={stage === "won" ? "default" : "outline"}
          />
        }
      >
        {stage === "won" && <Check />}
        {translate(`resources.deals.stage_actions.mark_${stage}`)}
      </DialogTrigger>
      <CloseDealContent
        stage={stage}
        openedAt={openedAt}
        finalFocus={() => (isSuccess ? progressRef.current : true)}
        onSubmit={(move) => mutate(move)}
        errorKey={error ? getDealStageErrorKey(error) : undefined}
        isPending={isPending}
      />
    </Dialog>
  );
};

const ADOPTION_ACTIONS = {
  "needs-onboarding": { source: "onboarded_on", label: "mark_onboarded" },
  "waiting-first-use": { source: "first_used_on", label: "record_first_use" },
} as const;

const AdoptionAction = ({
  deal,
  progressRef,
}: {
  deal: Deal;
  progressRef: ProgressRef;
}) => {
  const step = deal.onboarded_on ? getAfterSigning(deal) : "needs-onboarding";
  if (!step || step === "in-use") return null;
  return (
    <AdoptionDateButton
      key={step}
      deal={deal}
      progressRef={progressRef}
      {...ADOPTION_ACTIONS[step]}
    />
  );
};

const AdoptionDateButton = ({
  deal,
  progressRef,
  source,
  label,
}: {
  deal: Deal;
  progressRef: ProgressRef;
} & (typeof ADOPTION_ACTIONS)[keyof typeof ADOPTION_ACTIONS]) => {
  const translate = useTranslate();
  const notify = useNotify();
  const [isOpen, setIsOpen] = useState(false);
  const [update, { error, isPending, isSuccess, reset }] = useUpdate<Deal>(
    "deals",
    undefined,
    {
      mutationMode: "pessimistic",
      onSuccess: () => {
        setIsOpen(false);
        progressRef.current?.focus();
        notify("crm.deals.sheet.progress.date_saved", { type: "info" });
      },
    },
  );
  const title = translate(`crm.deals.sheet.progress.${label}`);

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        setIsOpen(open);
        if (open) reset();
      }}
    >
      <DialogTrigger
        render={<Button type="button" size="lg" className="self-start" />}
      >
        <Check />
        {title}
      </DialogTrigger>
      <DealActionContent
        title={title}
        finalFocus={() => (isSuccess ? progressRef.current : true)}
        record={{ [source]: getToday() }}
        onSubmit={(values) =>
          update("deals", {
            id: deal.id,
            data: { [source]: values[source] },
            previousData: deal,
          })
        }
        errorKey={error ? getAdoptionDateErrorKey(error) : undefined}
        isPending={isPending}
      >
        <DateInput
          source={source}
          validate={validateAdoptionDate}
          helperText={false}
        />
      </DealActionContent>
    </Dialog>
  );
};
