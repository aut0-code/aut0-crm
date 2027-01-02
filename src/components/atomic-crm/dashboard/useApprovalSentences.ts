import { differenceInCalendarDays } from "date-fns";
import { useTranslate } from "ra-core";

import { useDateLabel } from "../misc/redesign";
import type {
  ApprovalDecision,
  ApprovalDraft,
  ApprovalQueueItem,
} from "../providers/supabase/approval-queue";

const getDayKey = (date: string) => {
  const daysAgo = differenceInCalendarDays(new Date(), date);
  if (daysAgo === 0) return "today";
  return daysAgo === 1 ? "yesterday" : "on";
};

export const useReviewTitle = ({ channel, recipients }: ApprovalDraft) => {
  const translate = useTranslate();
  return (
    (channel === "email" && recipients[0]?.subject) ||
    translate(`crm.approvals.${channel}`)
  );
};

export const usePreparedLine = ({
  versionNumber,
  preparer,
  preparedAt,
}: Pick<ApprovalQueueItem, "versionNumber" | "preparer" | "preparedAt">) => {
  const translate = useTranslate();
  const formatDate = useDateLabel();
  return translate(`crm.approvals.prepared_${getDayKey(preparedAt)}`, {
    number: versionNumber,
    name: preparer,
    date: formatDate(preparedAt, { inline: true }),
  });
};

const getDecisionKey = (
  { decision, isSelfApproval, isByCurrentUser }: ApprovalDecision,
  isApproverNamed: boolean,
) => {
  if (isSelfApproval && isByCurrentUser) return "version_self_approved_by_you";
  const outcome = isSelfApproval ? "self_approved" : decision;
  return `version_${outcome}${isApproverNamed ? "_by" : ""}`;
};

export const useDecisionSentence = () => {
  const translate = useTranslate();
  const formatDate = useDateLabel();
  return (decision: ApprovalDecision, isApproverNamed: boolean) => {
    const { versionNumber, approver, decidedAt, reason } = decision;
    const sentence = translate(
      `crm.approvals.${getDecisionKey(decision, isApproverNamed)}`,
      {
        number: versionNumber,
        name: approver,
        when: translate(`crm.approvals.when_${getDayKey(decidedAt)}`, {
          date: formatDate(decidedAt, { inline: true }),
        }),
      },
    );
    return reason
      ? translate("crm.approvals.quoted_reason", { sentence, reason })
      : `${sentence}.`;
  };
};
