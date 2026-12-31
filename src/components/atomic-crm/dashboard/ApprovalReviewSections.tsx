import { Ban, ChevronLeft, ChevronRight } from "lucide-react";
import { useTranslate } from "ra-core";
import { useId, useState, type Ref } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { getAvatarColorIndex, getAvatarInitials } from "../misc/redesign";
import { StatusChip } from "../misc/redesign/StatusChip";
import type {
  ApprovalDecision,
  ApprovalDraft,
  ApprovalRecipient,
} from "../providers/supabase/approval-queue";
import {
  useDecisionSentence,
  usePreparedLine,
  useReviewTitle,
} from "./useApprovalSentences";
import { useRecipientStepper } from "./useRecipientStepper";

const PARAGRAPH_BREAK = /\r?\n\r?\n/;

export const ReviewHeader = ({
  draft,
  ref,
}: {
  draft: ApprovalDraft;
  ref: Ref<HTMLElement>;
}) => {
  const translate = useTranslate();
  const preparedLine = usePreparedLine(draft);
  const describeDecision = useDecisionSentence();
  const title = useReviewTitle(draft);
  const { channel, decision, history } = draft;
  return (
    <header
      ref={ref}
      tabIndex={-1}
      data-region="review-header"
      className="flex flex-col gap-2.5 border-b px-6 py-[22px] focus-visible:-outline-offset-2"
    >
      <div className="flex flex-wrap gap-2">
        <DecisionChip decision={decision} />
        <StatusChip
          meaning={channel}
          label={translate(`crm.approvals.${channel}`)}
        />
      </div>
      <h2 className="text-[24px] leading-[1.2] font-semibold tracking-[-0.015em]">
        {title}
      </h2>
      <p className="text-[14px] whitespace-pre-wrap text-muted-foreground">
        {history.length > 0
          ? `${preparedLine}. ${describeDecision(history[0], decision !== null)}`
          : preparedLine}
      </p>
      {history.length > 1 && (
        <DecisionHistory key={draft.draftId} history={history} />
      )}
    </header>
  );
};

export const DecisionChip = ({ decision }: Pick<ApprovalDraft, "decision">) => {
  const translate = useTranslate();
  return (
    <StatusChip
      meaning={decision?.decision ?? "pending"}
      label={translate(
        decision
          ? `crm.approvals.${decision.decision}`
          : "crm.approvals.pending_approval",
      )}
    />
  );
};

export const DecisionHistory = ({
  history,
}: {
  history: ApprovalDecision[];
}) => {
  const translate = useTranslate();
  const describeDecision = useDecisionSentence();
  const [isOpen, setIsOpen] = useState(false);
  const listId = useId();
  return (
    <>
      <Button
        type="button"
        variant="link"
        className="h-auto self-start p-0"
        aria-expanded={isOpen}
        aria-controls={isOpen ? listId : undefined}
        onClick={() => setIsOpen(!isOpen)}
      >
        {translate(
          isOpen ? "crm.approvals.hide_history" : "crm.approvals.show_history",
        )}
      </Button>
      {isOpen && (
        <ul
          id={listId}
          aria-label={translate("crm.approvals.history")}
          className="flex flex-col gap-1.5 text-[14px] whitespace-pre-wrap text-muted-foreground"
        >
          {history.map((decision) => (
            <li key={decision.id}>{describeDecision(decision, true)}</li>
          ))}
        </ul>
      )}
    </>
  );
};

export const RecipientList = ({ draft }: { draft: ApprovalDraft }) => {
  const translate = useTranslate();
  return (
    <section
      aria-label={translate("crm.approvals.recipients")}
      data-region="recipients"
    >
      <h3 className="pt-3.5 pr-4 pb-2.5 pl-6 text-[15px] font-semibold">
        {translate("crm.approvals.recipient_count", {
          smart_count: draft.recipientCount,
        })}
      </h3>
      <ul className="px-2">
        {draft.recipients.map((recipient) => (
          <RecipientRow key={recipient.id} recipient={recipient} />
        ))}
      </ul>
    </section>
  );
};

const RecipientRow = ({
  recipient: { contactName, address, channelScope, restrictionCodes },
}: {
  recipient: ApprovalRecipient;
}) => {
  const translate = useTranslate();
  const name = contactName ?? address;
  return (
    <li className="flex flex-wrap items-center gap-2.5 border-b px-4 py-[11px]">
      <RecipientAvatar name={name} className="size-8 text-[12px]" />
      <span className="flex min-w-0 flex-[1_1_180px] flex-col gap-px">
        <span className="font-medium">{name}</span>
        {contactName && (
          <span className="text-[13.5px] text-muted-foreground">{address}</span>
        )}
      </span>
      <StatusChip
        meaning={channelScope}
        label={translate(`crm.approvals.${channelScope}`)}
      />
      <RestrictionReasons codes={restrictionCodes} />
    </li>
  );
};

export const RecipientAvatar = ({
  name,
  className,
}: {
  name: string;
  className: string;
}) => {
  const colorIndex = getAvatarColorIndex(name);
  return (
    <span
      aria-hidden
      className={cn(
        "flex shrink-0 items-center justify-center rounded-full font-semibold",
        className,
      )}
      style={{
        backgroundColor: `var(--avatar-${colorIndex}-bg)`,
        color: `var(--avatar-${colorIndex}-fg)`,
      }}
    >
      {getAvatarInitials(name)}
    </span>
  );
};

export const RestrictionReasons = ({
  codes,
}: {
  codes: ApprovalRecipient["restrictionCodes"];
}) => {
  const translate = useTranslate();
  return codes.map((code) => (
    <p
      key={code}
      className="flex basis-full gap-x-2 text-[14px] text-destructive"
    >
      <Ban aria-hidden className="mt-0.5 size-4 shrink-0" />
      {translate(`resources.contacts.outreach.reasons.${code}`)}
    </p>
  ));
};

export const MessageParagraphs = ({ body }: { body: string }) =>
  body.split(PARAGRAPH_BREAK).map((paragraph, position) => (
    <p key={position} className="whitespace-pre-wrap">
      {paragraph}
    </p>
  ));

export const MessageStepper = ({ draft }: { draft: ApprovalDraft }) => {
  const translate = useTranslate();
  const { recipient, position, count, step } = useRecipientStepper(draft);
  const { contactName, address, subject, body } = recipient;
  return (
    <section
      aria-label={translate("crm.approvals.message")}
      data-region="message"
      className="flex flex-col gap-3.5 bg-panel px-6 py-[22px] not-last:border-b"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 aria-live="polite" className="text-[15px] font-semibold">
          {translate("crm.approvals.message_to", {
            name: contactName ?? address,
          })}
        </h3>
        {count > 1 && (
          <div className="flex items-center gap-1">
            <span className="pr-1.5 text-[13.5px] text-muted-foreground">
              {translate("crm.approvals.recipient_position", {
                position,
                count,
              })}
            </span>
            <Button
              type="button"
              variant="secondary"
              size="icon"
              aria-label={translate("crm.approvals.previous_recipient")}
              onClick={() => step(-1)}
            >
              <ChevronLeft />
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="icon"
              aria-label={translate("crm.approvals.next_recipient")}
              onClick={() => step(1)}
            >
              <ChevronRight />
            </Button>
          </div>
        )}
      </div>
      <div className="flex max-w-[640px] flex-col gap-3 rounded-lg border bg-card px-[22px] py-5 text-[15px] leading-[1.55]">
        {subject && <p className="mb-0.5 font-semibold">{subject}</p>}
        <MessageParagraphs body={body} />
      </div>
    </section>
  );
};
