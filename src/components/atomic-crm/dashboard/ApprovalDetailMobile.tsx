import { ChevronLeft, ChevronRight } from "lucide-react";
import { useTranslate } from "ra-core";
import { useRef, type Ref } from "react";
import { useLocation, useNavigate } from "react-router";

import { Button } from "@/components/ui/button";
import { StatusChip } from "../misc/redesign/StatusChip";
import type { ApprovalDraft } from "../providers/supabase/approval-queue";
import {
  DraftDecision,
  OpenDraft,
  type DecisionLayout,
  type DraftReviewProps,
} from "./ApprovalDetail";
import {
  ApprovalPage,
  ApprovalQueue,
  type ApprovalLinkState,
} from "./ApprovalQueue";
import {
  DecisionChip,
  DecisionHistory,
  MessageParagraphs,
  RecipientAvatar,
  RestrictionReasons,
} from "./ApprovalReviewSections";
import {
  useDecisionSentence,
  usePreparedLine,
  useReviewTitle,
} from "./useApprovalSentences";
import { useRecipientStepper } from "./useRecipientStepper";

export const ApprovalDetailMobile = () => {
  const translate = useTranslate();
  return (
    <ApprovalPage
      title={translate("crm.approvals.draft_title")}
      back={<BackToQueue />}
      hasSearch={false}
    >
      <OpenDraft Review={DraftReviewMobile} />
    </ApprovalPage>
  );
};

const BackToQueue = () => {
  const translate = useTranslate();
  const navigate = useNavigate();
  const state = useLocation().state as ApprovalLinkState;
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      aria-label={translate("crm.approvals.back_to_queue")}
      // Only a step back in the history restores the scroll position of the queue.
      onClick={() =>
        state?.isFromQueue ? navigate(-1) : navigate(ApprovalQueue.path)
      }
    >
      <ChevronLeft className="size-[21px]" />
    </Button>
  );
};

const DraftReviewMobile = ({ draft, refetch }: DraftReviewProps) => {
  const summaryRef = useRef<HTMLElement>(null);
  return (
    <article className="flex flex-col gap-4 text-[15px] leading-[1.45]">
      <PhoneReviewHeader ref={summaryRef} draft={draft} />
      <RecipientReader key={draft.revisionId} draft={draft} />
      <OnlyEarlierDecision draft={draft} />
      <DraftDecision
        draft={draft}
        refetch={refetch}
        onReloaded={() => summaryRef.current?.focus()}
        layout={PHONE_DECISION}
      />
    </article>
  );
};

const PhoneReviewHeader = ({
  draft,
  ref,
}: {
  draft: ApprovalDraft;
  ref: Ref<HTMLElement>;
}) => {
  const title = useReviewTitle(draft);
  const preparedLine = usePreparedLine(draft);
  const describeDecision = useDecisionSentence();
  const { decision, draftId, history } = draft;
  return (
    <header
      ref={ref}
      tabIndex={-1}
      data-region="review-header"
      className="flex scroll-mt-20 flex-col gap-[9px]"
    >
      <span>
        <DecisionChip decision={decision} />
      </span>
      <h2 className="text-[23px] leading-[1.2] font-semibold tracking-[-0.015em]">
        {title}
      </h2>
      <p className="text-[14px] whitespace-pre-wrap text-muted-foreground">
        {decision
          ? `${preparedLine}. ${describeDecision(decision, true)}`
          : preparedLine}
      </p>
      {history.length > 1 && (
        <DecisionHistory key={draftId} history={history} />
      )}
    </header>
  );
};

const OnlyEarlierDecision = ({
  draft: { decision, history },
}: {
  draft: ApprovalDraft;
}) => {
  const describeDecision = useDecisionSentence();
  if (decision || history.length !== 1) return null;
  return (
    <p className="text-[14px] whitespace-pre-wrap text-muted-foreground">
      {describeDecision(history[0], false)}
    </p>
  );
};

const CARD_CLASS = "rounded-xl border bg-card p-4 text-card-foreground";

const RecipientReader = ({ draft }: { draft: ApprovalDraft }) => {
  const translate = useTranslate();
  const { recipient, position, count, step } = useRecipientStepper(draft);
  const { contactName, address, channelScope, restrictionCodes } = recipient;
  const name = contactName ?? address;
  return (
    <>
      <section
        aria-label={translate("crm.approvals.recipient")}
        data-region="recipient"
        className={CARD_CLASS}
      >
        <div className="flex min-h-8 items-center justify-between gap-3">
          <h3
            aria-live="polite"
            className="text-[18px] font-semibold tracking-[-0.01em]"
          >
            {count > 1
              ? translate("crm.approvals.recipient_heading", {
                  position,
                  count,
                })
              : translate("crm.approvals.recipient")}
          </h3>
          {count > 1 && (
            <div className="flex">
              <Button
                type="button"
                variant="ghost"
                className="size-11 px-0"
                aria-label={translate("crm.approvals.previous_recipient")}
                onClick={() => step(-1)}
              >
                <ChevronLeft />
              </Button>
              <Button
                type="button"
                variant="ghost"
                className="size-11 px-0"
                aria-label={translate("crm.approvals.next_recipient")}
                onClick={() => step(1)}
              >
                <ChevronRight />
              </Button>
            </div>
          )}
        </div>
        <div className="flex flex-col gap-2.5 pt-1.5">
          <div className="flex items-center gap-[11px]">
            <RecipientAvatar name={name} className="size-[38px] text-[14px]" />
            <span className="flex min-w-0 flex-col gap-px">
              <span className="font-medium">{name}</span>
              {contactName && (
                <span className="text-[13.5px] text-muted-foreground">
                  {address}
                </span>
              )}
            </span>
          </div>
          <span>
            <StatusChip
              meaning={channelScope}
              label={translate(`crm.approvals.${channelScope}`)}
            />
          </span>
          <RestrictionReasons codes={restrictionCodes} />
        </div>
      </section>
      <section
        aria-label={translate("crm.approvals.message")}
        className={`${CARD_CLASS} flex flex-col gap-[11px] text-[15.5px] leading-[1.5]`}
      >
        {recipient.subject && (
          <p className="font-semibold">{recipient.subject}</p>
        )}
        <MessageParagraphs body={recipient.body} />
      </section>
    </>
  );
};

const FIXED_BAR_SPACER = "h-[calc(125px+env(safe-area-inset-bottom))]";
const FOCUS_CLEAR_OF_FIXED_BARS =
  "[&_[role=alert]]:scroll-mb-54 [&_textarea]:scroll-mb-54";

const FixedActionBar: DecisionLayout["Actions"] = ({ children }) => (
  <div className={FIXED_BAR_SPACER}>
    <div
      data-region="actions"
      className="fixed inset-x-0 bottom-[calc(61px+max(12px,env(safe-area-inset-bottom)))] z-10 flex flex-col gap-2 border-t bg-card py-3 pr-[max(1rem,env(safe-area-inset-right))] pl-[max(1rem,env(safe-area-inset-left))]"
    >
      {children}
    </div>
  </div>
);

const PHONE_DECISION: DecisionLayout = {
  areaClassName: FOCUS_CLEAR_OF_FIXED_BARS,
  Actions: FixedActionBar,
  approveClassName: "h-12 w-full",
  rejectClassName: "h-11 w-full",
};
