import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import { useTranslate } from "ra-core";
import { useRef, useState } from "react";
import { useParams } from "react-router";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useIsMobile } from "@/hooks/use-mobile";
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
  type ApprovalDecision,
  type ApprovalDraft,
  type DecisionErrorKey,
} from "../providers/supabase/approval-queue";
import {
  ApprovalLoadStatus,
  ApprovalPage,
  ApprovalQueue,
} from "./ApprovalQueue";
import {
  MessageStepper,
  RecipientList,
  ReviewHeader,
} from "./ApprovalReviewSections";

export const ApprovalDetail = () => {
  const translate = useTranslate();
  const isMobile = useIsMobile();
  const { id } = useParams();
  // Keyed so that a decision still being saved never reloads the next open draft.
  const review = <OpenDraft key={id} draftId={Number(id)} />;

  return isMobile ? (
    <ApprovalPage
      title={translate("crm.approvals.draft_title")}
      back={<MobileBackButton to={ApprovalQueue.path} />}
    >
      {review}
    </ApprovalPage>
  ) : (
    review
  );
};

ApprovalDetail.path = `${ApprovalQueue.path}/:id`;

const OpenDraft = ({ draftId }: { draftId: number }) => {
  const translate = useTranslate();
  const rejectExpiredSession = useRejectExpiredSession();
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
      void client.invalidateQueries({ queryKey: APPROVAL_QUEUE_QUERY_KEY });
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

  if (draft) return <DraftReview draft={draft} refetch={refetch} />;
  if (!canLoad || draft === null) {
    return <p>{translate("crm.approvals.not_found")}</p>;
  }
  return (
    <ApprovalLoadStatus
      error={error}
      message={translate("crm.approvals.draft_load_error")}
      onRetry={refetch}
    />
  );
};

type RefetchDraft = UseQueryResult<ApprovalDraft | null>["refetch"];

const DraftReview = ({
  draft,
  refetch,
}: {
  draft: ApprovalDraft;
  refetch: RefetchDraft;
}) => {
  const summaryRef = useRef<HTMLElement>(null);
  return (
    <article
      data-region="review"
      className="overflow-hidden rounded-xl border bg-card text-[14.5px] leading-[1.45] text-card-foreground wrap-anywhere"
    >
      <ReviewHeader ref={summaryRef} draft={draft} />
      <RecipientList draft={draft} />
      <MessageStepper key={`message-${draft.revisionId}`} draft={draft} />
      {draft.canDecide && (
        <DecisionForm
          key={`decision-${draft.revisionId}`}
          draft={draft}
          refetch={refetch}
          onReloaded={() => summaryRef.current?.focus()}
        />
      )}
    </article>
  );
};

const REASON_MAX_LENGTH = 500;

type DecisionProblem = DecisionErrorKey | "not_refreshed";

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

  const title = translate("crm.approvals.decision");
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
    <section aria-label={title} className="flex flex-col gap-3 px-6 pt-5 pb-6">
      <h2 className="text-xl font-semibold">{title}</h2>
      {problem && (
        <Alert variant="destructive" ref={focusOnMount} tabIndex={-1}>
          <AlertDescription>
            {translate(`crm.approvals.problems.${problem}`)}
          </AlertDescription>
          {reload.isError && (
            <AlertDescription>
              {translate("crm.approvals.draft_load_error")}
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
                ? translate("crm.approvals.load_new_version")
                : translate("crm.approvals.reload_draft")}
            </Button>
          )}
        </Alert>
      )}
      {(!problem || problem === "invalid") && (
        <>
          <div className="flex flex-col gap-2">
            <Label htmlFor="decision-reason">
              {translate("crm.approvals.reason_label")}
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
              {translate("crm.approvals.approve_blocked")}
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
                  })
                : translate("crm.approvals.approve")}
            </Button>
            <Button
              variant="outline"
              disabled={decide.isPending}
              onClick={() => decide.mutate("rejected")}
            >
              {isBatch
                ? translate("crm.approvals.reject_all", {
                    count: draft.recipientCount,
                  })
                : translate("crm.approvals.reject")}
            </Button>
          </div>
        </>
      )}
    </section>
  );
};
