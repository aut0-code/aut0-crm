import { useMutation } from "@tanstack/react-query";
import { format } from "date-fns";
import { Check, RefreshCw } from "lucide-react";
import {
  Form,
  maxLength,
  useNotify,
  useRefresh,
  useTranslate,
  useUpdate,
} from "ra-core";
import {
  useState,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import type { FieldValues } from "react-hook-form";

import { DateInput } from "@/components/admin/date-input";
import { TextInput } from "@/components/admin/text-input";
import { Button } from "@/components/ui/button";
import { Dialog, DialogTitle, DialogTrigger } from "@/components/ui/dialog";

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
import { getAfterSigning } from "./dealBoard";
import { DealDialogActions, DealDialogContent } from "./DealDialog";
import { getNextStages } from "./stages";

const MAX_EVIDENCE_LENGTH = 500;

const validateNotBlank = (value: string) =>
  value.trim() ? undefined : "ra.validation.required";

const getToday = () => format(new Date(), "yyyy-MM-dd");

const validateNotFuture = (message: string) => (value: string) =>
  value > getToday() ? message : undefined;

const validateSignedOn = [
  validateRequired,
  validateNotFuture("resources.deals.stage_actions.future_date"),
];
const validateAdoptionDate = [
  validateRequired,
  validateNotFuture("crm.deals.sheet.progress.future_date"),
];
const validateEvidence = [
  validateRequired,
  validateNotBlank,
  maxLength(MAX_EVIDENCE_LENGTH),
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
          <CloseDealButton deal={deal} progressRef={progressRef} stage="won">
            <DateInput
              source="signed_on"
              label="resources.deals.stage_actions.signature_date"
              validate={validateSignedOn}
              helperText={false}
            />
            <TextInput
              source="signature_evidence"
              placeholder={translate(
                "resources.deals.stage_actions.evidence_placeholder",
              )}
              multiline
              inputClassName="h-20 resize-y"
              validate={validateEvidence}
              helperText={false}
            />
          </CloseDealButton>
        )}
        {nextStages.includes("lost") && (
          <CloseDealButton deal={deal} progressRef={progressRef} stage="lost">
            <TextInput
              source="lost_reason"
              placeholder={translate(
                "resources.deals.stage_actions.reason_placeholder",
              )}
              multiline
              inputClassName="h-[122px] resize-y"
              validate={validateEvidence}
              helperText={false}
            />
          </CloseDealButton>
        )}
      </div>
      <p className="text-[14px] text-muted-foreground">
        {translate("crm.deals.sheet.progress.rule")}
      </p>
    </>
  );
};

const ActionError = ({ message }: { message?: string }) => {
  const translate = useTranslate();
  return message ? (
    <p role="alert" className="text-sm text-destructive">
      {translate(message)}
    </p>
  ) : null;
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
      <ActionError message={error ? getDealStageErrorKey(error) : undefined} />
    </>
  );
};

type ActionDialogProps = {
  title: string;
  submitLabel?: string;
  region?: string;
  trigger: ReactElement;
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
  record?: Partial<Deal>;
  onSubmit: (values: FieldValues) => void;
  errorKey?: string;
  isPending: boolean;
  isSuccess: boolean;
  progressRef: ProgressRef;
  children: ReactNode;
};

const ActionDialog = ({
  title,
  submitLabel,
  region,
  trigger,
  isOpen,
  onOpenChange,
  record = {},
  onSubmit,
  errorKey,
  isPending,
  isSuccess,
  progressRef,
  children,
}: ActionDialogProps) => {
  const translate = useTranslate();
  return (
    <Dialog open={isOpen} onOpenChange={onOpenChange}>
      <DialogTrigger render={trigger} />
      <DealDialogContent
        data-region={region}
        finalFocus={() => (isSuccess ? progressRef.current : true)}
      >
        <Form
          record={record}
          onSubmit={onSubmit}
          noValidate
          disableInvalidFormNotification
          className="flex flex-col gap-4"
        >
          <DialogTitle>{title}</DialogTitle>
          {children}
          <ActionError message={errorKey} />
          <DealDialogActions>
            <Button
              type="submit"
              size="lg"
              disabled={isPending}
              focusableWhenDisabled
              aria-busy={isPending || undefined}
            >
              {isPending && (
                <RefreshCw className="animate-spin motion-reduce:animate-none" />
              )}
              {submitLabel ?? translate("ra.action.save")}
            </Button>
          </DealDialogActions>
        </Form>
      </DealDialogContent>
    </Dialog>
  );
};

const CloseDealButton = ({
  deal,
  progressRef,
  stage,
  children,
}: {
  deal: Deal;
  progressRef: ProgressRef;
  stage: "won" | "lost";
  children: ReactNode;
}) => {
  const translate = useTranslate();
  const [isOpen, setIsOpen] = useState(false);
  const { error, isPending, isSuccess, mutate, reset } = useMoveStage(
    deal,
    () => setIsOpen(false),
  );
  const title = translate(`resources.deals.stage_actions.mark_${stage}`);

  return (
    <ActionDialog
      title={title}
      submitLabel={title}
      region={`mark-${stage}`}
      trigger={
        <Button
          type="button"
          size="lg"
          variant={stage === "won" ? "default" : "outline"}
        >
          {stage === "won" && <Check />}
          {title}
        </Button>
      }
      isOpen={isOpen}
      onOpenChange={(open) => {
        setIsOpen(open);
        if (open) reset();
      }}
      onSubmit={(values) => mutate({ ...values, stage })}
      errorKey={error ? getDealStageErrorKey(error) : undefined}
      isPending={isPending}
      isSuccess={isSuccess}
      progressRef={progressRef}
    >
      {children}
    </ActionDialog>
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
    <ActionDialog
      title={title}
      trigger={
        <Button type="button" size="lg" className="self-start">
          <Check />
          {title}
        </Button>
      }
      isOpen={isOpen}
      onOpenChange={(open) => {
        setIsOpen(open);
        if (open) reset();
      }}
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
      isSuccess={isSuccess}
      progressRef={progressRef}
    >
      <DateInput
        source={source}
        validate={validateAdoptionDate}
        helperText={false}
      />
    </ActionDialog>
  );
};
