import { useMutation } from "@tanstack/react-query";
import { format } from "date-fns";
import {
  Form,
  maxLength,
  required,
  useNotify,
  useRefresh,
  useTranslate,
} from "ra-core";
import { useRef, useState, type ReactNode, type RefObject } from "react";
import type { FieldValues } from "react-hook-form";

import { DateInput } from "@/components/admin/date-input";
import { TextInput } from "@/components/admin/text-input";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

import {
  isSupabaseBackend,
  useRejectExpiredSession,
} from "../companies/useAccountLinks";
import {
  getDealStageErrorKey,
  moveDealStage,
  type DealStageMove,
} from "../providers/supabase/deal-pipeline";
import type { Deal } from "../types";
import { getNextStages } from "./stages";

const MAX_EVIDENCE_LENGTH = 500;

const validateNotBlank = (value: string) =>
  value.trim() ? undefined : "ra.validation.required";

const validateNotFuture = (value: string) =>
  value > format(new Date(), "yyyy-MM-dd")
    ? "resources.deals.stage_actions.future_date"
    : undefined;

const validateSignedOn = [required(), validateNotFuture];
const validateEvidence = [
  required(),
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

export const DealStageActions = ({
  deal,
  stageLabel,
}: {
  deal: Deal;
  stageLabel?: string;
}) => {
  const stageRef = useRef<HTMLSpanElement>(null);
  const nextStages =
    isSupabaseBackend() && !deal.archived_at ? getNextStages(deal.stage) : [];

  return (
    <>
      <span ref={stageRef} tabIndex={-1} className="text-sm">
        {stageLabel}
      </span>
      {nextStages.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-2">
          {nextStages.includes("in-discussion") && (
            <StartDiscussionButton deal={deal} stageRef={stageRef} />
          )}
          {nextStages.includes("won") && (
            <CloseDealButton deal={deal} stageRef={stageRef} stage="won">
              <DateInput
                source="signed_on"
                validate={validateSignedOn}
                helperText={false}
              />
              <TextInput
                source="signature_evidence"
                multiline
                rows={3}
                validate={validateEvidence}
                helperText={false}
              />
            </CloseDealButton>
          )}
          {nextStages.includes("lost") && (
            <CloseDealButton deal={deal} stageRef={stageRef} stage="lost">
              <TextInput
                source="lost_reason"
                multiline
                rows={3}
                validate={validateEvidence}
                helperText={false}
              />
            </CloseDealButton>
          )}
        </div>
      )}
    </>
  );
};

type StageRef = RefObject<HTMLSpanElement | null>;

const StageError = ({ error }: { error: unknown }) => {
  const translate = useTranslate();
  return error ? (
    <p role="alert" className="text-sm text-destructive">
      {translate(getDealStageErrorKey(error))}
    </p>
  ) : null;
};

const StartDiscussionButton = ({
  deal,
  stageRef,
}: {
  deal: Deal;
  stageRef: StageRef;
}) => {
  const translate = useTranslate();
  const { error, isPending, mutate } = useMoveStage(deal, () =>
    stageRef.current?.focus(),
  );
  return (
    <>
      <Button
        type="button"
        size="sm"
        disabled={isPending}
        focusableWhenDisabled
        onClick={() => mutate({ stage: "in-discussion" })}
      >
        {translate("resources.deals.stage_actions.start_discussion")}
      </Button>
      <StageError error={error} />
    </>
  );
};

const CloseDealButton = ({
  deal,
  stageRef,
  stage,
  children,
}: {
  deal: Deal;
  stageRef: StageRef;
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
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        setIsOpen(open);
        if (open) reset();
      }}
    >
      <DialogTrigger
        render={
          <Button
            type="button"
            size="sm"
            variant={stage === "won" ? "default" : "outline"}
          />
        }
      >
        {title}
      </DialogTrigger>
      <DialogContent
        className="shadow-lg"
        finalFocus={() => (isSuccess ? stageRef.current : true)}
      >
        <Form
          record={{}}
          onSubmit={(values: FieldValues) => mutate({ ...values, stage })}
          noValidate
          disableInvalidFormNotification
          className="flex flex-col gap-4"
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>
              {translate("resources.deals.stage_actions.final")}
            </DialogDescription>
          </DialogHeader>
          {children}
          <StageError error={error} />
          <DialogFooter>
            <Button type="submit" disabled={isPending} focusableWhenDisabled>
              {translate("ra.action.save")}
            </Button>
          </DialogFooter>
        </Form>
      </DialogContent>
    </Dialog>
  );
};
