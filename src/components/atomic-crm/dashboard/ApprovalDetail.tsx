import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import { Ban } from "lucide-react";
import { useTranslate } from "ra-core";
import { useRef, useState } from "react";
import { Link, useParams } from "react-router";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  isSupabaseBackend,
  useRejectExpiredSession,
} from "../companies/useAccountLinks";
import { MobileBackButton } from "../misc/MobileBackButton";
import {
  APPROVAL_QUEUE_QUERY_KEY,
  decideOutreachDraft,
  fetchApprovalDraft,
  getDecisionErrorKey,
  refreshPendingApprovalCount,
  type ApprovalDecision,
  type ApprovalDraft,
  type ApprovalRecipient,
  type DecisionErrorKey,
} from "../providers/supabase/approval-queue";
import {
  ApprovalLoadStatus,
  ApprovalPage,
  ApprovalQueue,
  DecisionBadge,
  DecisionSummary,
  PreparedBy,
  RecipientCount,
} from "./ApprovalQueue";

export const ApprovalDetail = () => {
  const translate = useTranslate();
  const rejectExpiredSession = useRejectExpiredSession();
  const draftId = Number(useParams().id);
  const canLoad = isSupabaseBackend() && Number.isSafeInteger(draftId);
  const {
    data: draft,
    error,
    refetch,
  } = useQuery({
    queryKey: ["approval-draft", draftId],
    queryFn: async ({ client }) => {
      const loaded =
        await fetchApprovalDraft(draftId).catch(rejectExpiredSession);
      refreshPendingApprovalCount(client);
      return loaded;
    },
    enabled: canLoad,
    // The text must not change while someone reads it, but reopening reloads it.
    staleTime: Infinity,
    gcTime: 0,
    // The Supabase client already retries dropped requests.
    retry: false,
    meta: { persist: false },
  });

  return (
    <ApprovalPage
      title={translate("crm.approvals.draft_title", { _: "Draft review" })}
      back={{
        mobile: <MobileBackButton to={ApprovalQueue.path} />,
        desktop: (
          <Link
            to={ApprovalQueue.path}
            className="w-fit text-sm text-link underline-offset-4 hover:underline"
          >
            {translate("crm.approvals.back", { _: "Back to approvals" })}
          </Link>
        ),
      }}
    >
      {draft ? (
        <DraftReview draft={draft} refetch={refetch} />
      ) : !canLoad || draft === null ? (
        <p>
          {translate("crm.approvals.not_found", {
            _: "This draft does not exist or you cannot see it.",
          })}
        </p>
      ) : (
        <ApprovalLoadStatus
          error={error}
          message={translate("crm.approvals.draft_load_error", {
            _: "This draft could not be loaded.",
          })}
          onRetry={refetch}
        />
      )}
    </ApprovalPage>
  );
};

ApprovalDetail.path = `${ApprovalQueue.path}/:id`;

type RefetchDraft = UseQueryResult<ApprovalDraft | null>["refetch"];

const DraftReview = ({
  draft,
  refetch,
}: {
  draft: ApprovalDraft;
  refetch: RefetchDraft;
}) => {
  const translate = useTranslate();
  const summaryRef = useRef<HTMLDivElement>(null);
  const recipientsTitle = translate("crm.approvals.recipients", {
    _: "Recipients",
  });
  const historyTitle = translate("crm.approvals.history", {
    _: "Decision history",
  });
  return (
    <>
      <div
        ref={summaryRef}
        tabIndex={-1}
        className="flex flex-col gap-2 text-sm"
      >
        <div className="flex flex-wrap items-center gap-2">
          <DecisionBadge decision={draft.decision?.decision} />
          <Badge variant="outline">
            {draft.channel === "email"
              ? translate("crm.approvals.email", { _: "Email" })
              : translate("crm.approvals.text", { _: "Text message" })}
          </Badge>
          <RecipientCount count={draft.recipientCount} />
        </div>
        <PreparedBy version={draft} />
      </div>
      <section aria-label={recipientsTitle} className="flex flex-col gap-3">
        <h2 className="text-xl font-semibold">{recipientsTitle}</h2>
        <ul className="flex flex-col gap-3">
          {draft.recipients.map((recipient) => (
            <li key={recipient.id}>
              <RecipientMessage recipient={recipient} />
            </li>
          ))}
        </ul>
      </section>
      {draft.canDecide && (
        <DecisionForm
          key={draft.revisionId}
          draft={draft}
          refetch={refetch}
          onReloaded={() => summaryRef.current?.focus()}
        />
      )}
      <section aria-label={historyTitle} className="flex flex-col gap-3">
        <h2 className="text-xl font-semibold">{historyTitle}</h2>
        {draft.history.length === 0 ? (
          <p className="text-muted-foreground">
            {translate("crm.approvals.no_history", {
              _: "No decisions recorded yet.",
            })}
          </p>
        ) : (
          <ul className="flex flex-col gap-3 text-sm wrap-anywhere">
            {draft.history.map((decision) => (
              <li key={decision.id}>
                <DecisionSummary decision={decision} />
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
};

const REASON_MAX_LENGTH = 500;

type DecisionProblem = DecisionErrorKey | "not_refreshed";

const PROBLEM_MESSAGES: Record<DecisionProblem, string> = {
  stale:
    "This draft changed after you opened it. Nothing was approved or sent. Review the new version.",
  forbidden:
    "You cannot decide this draft. Only a designated approver who did not prepare it can.",
  recipient_restricted:
    "A recipient is now marked do not contact. Nothing was approved or sent. Reload the draft to see the reason or reject it.",
  conflict: "This version was already decided.",
  invalid:
    "The reason was not accepted. Leave out patient, claim and account identifiers.",
  not_found: "This draft does not exist or you cannot see it.",
  unknown:
    "The decision could not be confirmed. Nothing was sent. Reload the draft to check it.",
  not_refreshed:
    "The decision was saved, but this page could not be refreshed.",
};

const APPROVE_BLOCKED_ID = "approve-blocked-reason";

const focusOnMount = (element: HTMLElement | null) => element?.focus();

const DecisionForm = ({
  draft,
  refetch,
  onReloaded,
}: {
  draft: ApprovalDraft;
  refetch: RefetchDraft;
  onReloaded: () => void;
}) => {
  const translate = useTranslate();
  const queryClient = useQueryClient();
  const rejectExpiredSession = useRejectExpiredSession();
  const [reason, setReason] = useState("");
  const decide = useMutation({
    mutationFn: (decision: ApprovalDecision["decision"]) =>
      decideOutreachDraft({
        ...draft,
        decision,
        reason: reason.trim() || null,
      }).catch(rejectExpiredSession),
    // A decision made offline must fail now, not be sent once back online.
    networkMode: "always",
    onSuccess: async () => {
      const { isSuccess } = await refetch();
      if (isSuccess) onReloaded();
    },
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: APPROVAL_QUEUE_QUERY_KEY }),
  });
  const reload = useMutation({
    mutationFn: () => refetch({ throwOnError: true }),
    networkMode: "always",
    onSuccess: () => {
      decide.reset();
      onReloaded();
    },
  });

  const title = translate("crm.approvals.decision", { _: "Decision" });
  const problem: DecisionProblem | null = decide.isError
    ? getDecisionErrorKey(decide.error)
    : decide.isSuccess
      ? "not_refreshed"
      : null;
  const isBatch = draft.recipientCount > 1;
  const isApproveBlocked = draft.recipients.some(
    ({ restrictionCodes }) => restrictionCodes.length > 0,
  );

  return (
    <section aria-label={title} className="flex flex-col gap-3">
      <h2 className="text-xl font-semibold">{title}</h2>
      {problem && (
        <Alert variant="destructive" ref={focusOnMount} tabIndex={-1}>
          <AlertDescription>
            {translate(`crm.approvals.problems.${problem}`, {
              _: PROBLEM_MESSAGES[problem],
            })}
          </AlertDescription>
          {reload.isError && (
            <AlertDescription>
              {translate("crm.approvals.draft_load_error", {
                _: "This draft could not be loaded.",
              })}
            </AlertDescription>
          )}
          {problem !== "forbidden" && problem !== "invalid" && (
            <Button
              variant="outline"
              className="mt-2 w-fit"
              disabled={reload.isPending}
              onClick={() => reload.mutate()}
            >
              {problem === "stale"
                ? translate("crm.approvals.load_new_version", {
                    _: "Load the new version",
                  })
                : translate("crm.approvals.reload_draft", {
                    _: "Reload the draft",
                  })}
            </Button>
          )}
        </Alert>
      )}
      {(!problem || problem === "invalid") && (
        <>
          <div className="flex flex-col gap-2">
            <Label htmlFor="decision-reason">
              {translate("crm.approvals.reason_label", {
                _: "Reason (optional)",
              })}
            </Label>
            <Textarea
              id="decision-reason"
              value={reason}
              maxLength={REASON_MAX_LENGTH}
              disabled={decide.isPending}
              onChange={(event) => setReason(event.target.value)}
            />
          </div>
          {isApproveBlocked && (
            <p id={APPROVE_BLOCKED_ID} className="text-sm text-destructive">
              {translate("crm.approvals.approve_blocked", {
                _: "This draft cannot be approved because it has a do-not-contact recipient. You can still reject it.",
              })}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={decide.isPending || isApproveBlocked}
              aria-describedby={
                isApproveBlocked ? APPROVE_BLOCKED_ID : undefined
              }
              onClick={() => decide.mutate("approved")}
            >
              {isBatch
                ? translate("crm.approvals.approve_all", {
                    count: draft.recipientCount,
                    _: "Approve all %{count} recipients",
                  })
                : translate("crm.approvals.approve", { _: "Approve" })}
            </Button>
            <Button
              variant="outline"
              disabled={decide.isPending}
              onClick={() => decide.mutate("rejected")}
            >
              {isBatch
                ? translate("crm.approvals.reject_all", {
                    count: draft.recipientCount,
                    _: "Reject all %{count} recipients",
                  })
                : translate("crm.approvals.reject", { _: "Reject" })}
            </Button>
          </div>
        </>
      )}
    </section>
  );
};

const RecipientMessage = ({ recipient }: { recipient: ApprovalRecipient }) => {
  const translate = useTranslate();
  return (
    <Card size="sm">
      <CardContent className="flex flex-col gap-3 wrap-anywhere">
        <div className="flex flex-wrap items-center gap-2">
          {recipient.contactName && (
            <span className="font-medium">{recipient.contactName}</span>
          )}
          <span className="text-muted-foreground">{recipient.address}</span>
          <Badge variant="secondary">
            {recipient.channelScope === "direct"
              ? translate("crm.approvals.direct", { _: "Direct" })
              : translate("crm.approvals.shared", { _: "Shared" })}
          </Badge>
        </div>
        {recipient.restrictionCodes.map((code) => (
          <p key={code} className="flex gap-x-2 text-sm text-destructive">
            <Ban aria-hidden className="mt-0.5 size-4 shrink-0" />
            {translate(`resources.contacts.outreach.reasons.${code}`)}
          </p>
        ))}
        {recipient.subject && (
          <h3 className="text-base font-semibold">{recipient.subject}</h3>
        )}
        <p className="whitespace-pre-wrap">{recipient.body}</p>
      </CardContent>
    </Card>
  );
};
