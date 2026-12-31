import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import { useTranslate, type Identifier } from "ra-core";
import { useRef, useState, type ReactNode } from "react";
import { useParams } from "react-router";

import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useIsMobile } from "@/hooks/use-mobile";
import {
  isSupabaseBackend,
  useRejectExpiredSession,
} from "../companies/useAccountLinks";
import { MobileBackButton } from "../misc/MobileBackButton";
import { AlertBanner } from "../misc/redesign";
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
  const [decidedRevisionId, setDecidedRevisionId] = useState<Identifier>();
  const { canDecide, decision, revisionId } = draft;
  return (
    <article
      data-region="review"
      className="overflow-hidden rounded-xl border bg-card text-[14.5px] leading-[1.45] text-card-foreground wrap-anywhere"
    >
      <ReviewHeader ref={summaryRef} draft={draft} />
      <RecipientList draft={draft} />
      <MessageStepper key={`message-${revisionId}`} draft={draft} />
      {canDecide && (
        <DecisionForm
          key={`decision-${revisionId}`}
          draft={draft}
          refetch={refetch}
          onDecided={() => setDecidedRevisionId(revisionId)}
          onReloaded={() => summaryRef.current?.focus()}
        />
      )}
      {decision && decidedRevisionId === revisionId && (
        <DecisionOutcome draft={draft} decision={decision.decision} />
      )}
      {!canDecide && !decision && <DecisionNotAllowed />}
    </article>
  );
};

const DecisionArea = ({ children }: { children: ReactNode }) => {
  const translate = useTranslate();
  return (
    <section
      aria-label={translate("crm.approvals.decision")}
      data-region="decision"
      className="flex flex-col gap-3.5 px-6 pt-5 pb-6"
    >
      {children}
    </section>
  );
};

const DecisionOutcome = ({
  draft: { versionNumber, recipientCount },
  decision,
}: {
  draft: ApprovalDraft;
  decision: ApprovalDecision["decision"];
}) => {
  const translate = useTranslate();
  const key = `crm.approvals.you_${decision}`;
  return (
    <DecisionArea>
      <p>
        {translate(recipientCount > 1 ? `${key}_all` : key, {
          number: versionNumber,
          count: recipientCount,
        })}
      </p>
    </DecisionArea>
  );
};

const DecisionNotAllowed = () => {
  const translate = useTranslate();
  return (
    <DecisionArea>
      <p className="text-muted-foreground">
        {translate("crm.approvals.problems.forbidden")}
      </p>
    </DecisionArea>
  );
};

const REASON_MAX_LENGTH = 500;
const DECISION_BUTTON_CLASS = "h-11 px-[18px] text-[15px]";

type DecisionProblem = DecisionErrorKey | "not_refreshed";

const DecisionForm = ({
  draft,
  refetch,
  onDecided,
  onReloaded,
}: {
  draft: ApprovalDraft;
  refetch: RefetchDraft;
  onDecided: () => void;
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
      onDecided();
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

  const problem: DecisionProblem | null = decide.isError
    ? getDecisionErrorKey(decide.error)
    : decide.isSuccess
      ? "not_refreshed"
      : null;
  const { recipientCount, recipients } = draft;
  const isBatch = recipientCount > 1;
  const isApproveBlocked = recipients.some(
    ({ restrictionCodes }) => restrictionCodes.length > 0,
  );
  const reject = (className?: string) => (
    <Button
      type="button"
      variant="secondary"
      className={className}
      disabled={decide.isPending}
      onClick={() => decide.mutate("rejected")}
    >
      {isBatch
        ? translate("crm.approvals.reject_all", { count: recipientCount })
        : translate("crm.approvals.reject")}
    </Button>
  );

  return (
    <DecisionArea>
      {problem && (
        <DecisionRefusal
          problem={problem}
          isReloading={reload.isPending}
          isReloadFailed={reload.isError}
          onReload={() => reload.mutate()}
        />
      )}
      {(!problem || problem === "invalid") && (
        <>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="decision-reason">
              {translate("crm.approvals.reason_label")}
            </Label>
            <Textarea
              id="decision-reason"
              className="field-sizing-fixed h-[72px] min-h-[72px]"
              placeholder={translate("crm.approvals.reason_placeholder")}
              value={reason}
              maxLength={REASON_MAX_LENGTH}
              disabled={decide.isPending}
              onChange={(event) => setReason(event.target.value)}
            />
          </div>
          {isApproveBlocked ? (
            <AlertBanner
              data-region="a-recipient-is-blocked"
              tone="error"
              action={reject()}
            >
              {translate("crm.approvals.approve_blocked")}
            </AlertBanner>
          ) : (
            <div className="flex flex-wrap gap-2.5">
              <Button
                type="button"
                className={DECISION_BUTTON_CLASS}
                disabled={decide.isPending}
                onClick={() => decide.mutate("approved")}
              >
                {isBatch
                  ? translate("crm.approvals.approve_all", {
                      count: recipientCount,
                    })
                  : translate("crm.approvals.approve")}
              </Button>
              {reject(DECISION_BUTTON_CLASS)}
            </div>
          )}
        </>
      )}
    </DecisionArea>
  );
};

const focusOnMount = (element: HTMLElement | null) => element?.focus();

const DecisionRefusal = ({
  problem,
  isReloading,
  isReloadFailed,
  onReload,
}: {
  problem: DecisionProblem;
  isReloading: boolean;
  isReloadFailed: boolean;
  onReload: () => void;
}) => {
  const translate = useTranslate();
  const isStale = problem === "stale";
  const canReload = problem !== "forbidden" && problem !== "invalid";
  return (
    <AlertBanner
      ref={focusOnMount}
      tabIndex={-1}
      data-region={isStale ? "the-draft-changed-while-open" : undefined}
      tone={isStale ? "warning" : "error"}
      action={
        canReload && (
          <Button
            type="button"
            variant="secondary"
            disabled={isReloading}
            onClick={onReload}
          >
            {translate(
              isStale
                ? "crm.approvals.load_new_version"
                : "crm.approvals.reload_draft",
            )}
          </Button>
        )
      }
    >
      {translate(`crm.approvals.problems.${problem}`)}
      {isReloadFailed && (
        <span className="mt-1 block">
          {translate("crm.approvals.draft_load_error")}
        </span>
      )}
    </AlertBanner>
  );
};
