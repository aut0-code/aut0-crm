import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslate, type Identifier } from "ra-core";
import { useRef, useState, type ComponentType, type ReactNode } from "react";
import { useParams } from "react-router";

import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import {
  isSupabaseBackend,
  useRejectExpiredSession,
} from "../companies/useAccountLinks";
import { AlertBanner } from "../misc/redesign";
import {
  APPROVAL_QUEUE_QUERY_KEY,
  decideOutreachDraft,
  fetchApprovalDraft,
  getDecisionErrorKey,
  type ApprovalDecision,
  type ApprovalDraft,
  type DecisionDenialReason,
  type DecisionErrorKey,
} from "../providers/supabase/approval-queue";
import { ApprovalLoadStatus, ApprovalQueue } from "./ApprovalQueue";
import {
  MessageStepper,
  RecipientList,
  ReviewHeader,
} from "./ApprovalReviewSections";

export const ApprovalDetail = () => <OpenDraft Review={DraftReview} />;

ApprovalDetail.path = `${ApprovalQueue.path}/:id`;

type LoadedApprovalDraft = ApprovalDraft & { loadStartedAt: number };

export type DraftReviewProps = {
  draft: LoadedApprovalDraft;
  refetch: () => Promise<unknown>;
};

type ReviewLayout = { Review: ComponentType<DraftReviewProps> };

export const OpenDraft = ({ Review }: ReviewLayout) => {
  const { id } = useParams();
  // Keyed so that a decision still being saved never reloads the next open draft.
  return <LoadedDraft key={id} draftId={Number(id)} Review={Review} />;
};

const LoadedDraft = ({
  draftId,
  Review,
}: ReviewLayout & { draftId: number }) => {
  const translate = useTranslate();
  const rejectExpiredSession = useRejectExpiredSession();
  const loadCount = useRef(0);
  const [decisionReloadError, setDecisionReloadError] = useState<unknown>(null);
  const canLoad = isSupabaseBackend() && Number.isSafeInteger(draftId);
  const {
    data: draft,
    error,
    refetch,
  } = useQuery({
    queryKey: ["approval-draft", draftId],
    queryFn: async ({
      client,
      signal,
    }): Promise<LoadedApprovalDraft | null> => {
      loadCount.current += 1;
      const loadStartedAt = performance.now();
      const loaded =
        await fetchApprovalDraft(draftId).catch(rejectExpiredSession);
      // Using the signal also drops the load of a closed draft, so reopening starts a new one.
      signal.throwIfAborted();
      void client.invalidateQueries({ queryKey: APPROVAL_QUEUE_QUERY_KEY });
      return loaded && { ...loaded, loadStartedAt };
    },
    enabled: canLoad,
    // The text must not change while someone reads it, but reopening reloads it.
    staleTime: Infinity,
    gcTime: 0,
    // The Supabase client already retries dropped requests.
    retry: false,
    // A reload after a decision must fail offline, not wait for the connection.
    networkMode: "always",
    meta: { persist: false },
  });

  // The decision form shows the failure of its own reload, but not of a later refresh.
  const reloadDraft = async () => {
    const reload = refetch({ throwOnError: true });
    const reloadCount = loadCount.current;
    try {
      await reload;
    } catch (reloadError) {
      if (loadCount.current === reloadCount) {
        setDecisionReloadError(reloadError);
      }
      throw reloadError;
    }
  };

  if (!canLoad || (draft === null && !error)) {
    return <p>{translate("crm.approvals.not_found")}</p>;
  }
  const isReviewShown = draft && (!error || error === decisionReloadError);
  return (
    <>
      {!isReviewShown && (
        <ApprovalLoadStatus
          error={error}
          message={translate("crm.approvals.draft_load_error")}
          onRetry={refetch}
        />
      )}
      {draft && (
        // Hidden, not removed, to keep a typed reason until the draft loads again.
        <div hidden={!isReviewShown}>
          <Review draft={draft} refetch={reloadDraft} />
        </div>
      )}
    </>
  );
};

const DraftReview = ({ draft, refetch }: DraftReviewProps) => {
  const summaryRef = useRef<HTMLElement>(null);
  return (
    <article
      data-region="review"
      className="overflow-hidden rounded-xl border bg-card text-[14.5px] leading-[1.45] text-card-foreground wrap-anywhere"
    >
      <ReviewHeader ref={summaryRef} draft={draft} />
      <RecipientList draft={draft} />
      <MessageStepper key={draft.revisionId} draft={draft} />
      <DraftDecision
        draft={draft}
        refetch={refetch}
        onReloaded={() => summaryRef.current?.focus()}
        layout={DESKTOP_DECISION}
      />
    </article>
  );
};

export type DecisionLayout = {
  areaClassName?: string;
  Actions: ComponentType<{ children: ReactNode }>;
  approveClassName: string;
  rejectClassName: string;
};

const DECISION_BUTTON_CLASS = "h-11 px-[18px] text-[15px]";

const DESKTOP_DECISION: DecisionLayout = {
  areaClassName: "px-6 pt-5 pb-6",
  Actions: ({ children }) => (
    <div className="flex flex-wrap gap-2.5">{children}</div>
  ),
  approveClassName: DECISION_BUTTON_CLASS,
  rejectClassName: DECISION_BUTTON_CLASS,
};

type DraftDecisionProps = DraftReviewProps & {
  onReloaded: () => void;
  layout: DecisionLayout;
};

export const DraftDecision = (props: DraftDecisionProps) => {
  const { draft, layout } = props;
  const { canDecide, decision, revisionId } = draft;
  const [decidedRevisionId, setDecidedRevisionId] = useState<Identifier>();
  const isJustDecided = decision && decidedRevisionId === revisionId;
  if (decision && !isJustDecided) return null;
  return (
    <DecisionArea className={layout.areaClassName}>
      {canDecide && (
        <DecisionForm
          key={revisionId}
          {...props}
          onDecided={() => setDecidedRevisionId(revisionId)}
        />
      )}
      {isJustDecided && <DecisionOutcome draft={draft} decision={decision} />}
      {!canDecide && !decision && (
        <DecisionNotAllowed denialReason={draft.denialReason} />
      )}
    </DecisionArea>
  );
};

const DecisionArea = ({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) => {
  const translate = useTranslate();
  return (
    <section
      aria-label={translate("crm.approvals.decision")}
      data-region="decision"
      className={cn("flex flex-col gap-3.5", className)}
    >
      {children}
    </section>
  );
};

const DecisionOutcome = ({
  draft: { versionNumber, recipientCount },
  decision: { decision, isSelfApproval },
}: {
  draft: ApprovalDraft;
  decision: ApprovalDecision;
}) => {
  const translate = useTranslate();
  const key = `crm.approvals.you_${isSelfApproval ? "self_approved" : decision}`;
  return (
    <p>
      {translate(recipientCount > 1 ? `${key}_all` : key, {
        number: versionNumber,
        count: recipientCount,
      })}
    </p>
  );
};

const DecisionNotAllowed = ({
  denialReason,
}: {
  denialReason: DecisionDenialReason | null;
}) => {
  const translate = useTranslate();
  const key =
    denialReason === null || denialReason === "not_approver"
      ? "problems.forbidden"
      : `denial.${denialReason}`;
  return (
    <p className="text-muted-foreground">{translate(`crm.approvals.${key}`)}</p>
  );
};

const REASON_MAX_LENGTH = 500;

type DecisionProblem = DecisionErrorKey | "not_refreshed";

const DecisionForm = ({
  draft,
  refetch,
  onDecided,
  onReloaded,
  layout: { Actions, approveClassName, rejectClassName },
}: DraftDecisionProps & { onDecided: () => void }) => {
  const translate = useTranslate();
  const queryClient = useQueryClient();
  const rejectExpiredSession = useRejectExpiredSession();
  const [reason, setReason] = useState("");
  const [refusedAt, setRefusedAt] = useState(0);
  const decide = useMutation({
    mutationFn: (decision: ApprovalDecision["decision"]) =>
      decideOutreachDraft({
        ...draft,
        decision,
        reason: reason.trim() || null,
      }).catch(rejectExpiredSession),
    // A decision made offline must fail now, not be sent once back online.
    networkMode: "always",
    onMutate: () => reload.reset(),
    onError: () => setRefusedAt(performance.now()),
    onSuccess: async () => {
      onDecided();
      try {
        await refetch();
      } catch {
        return; // The form then shows the "not_refreshed" problem.
      }
      onReloaded();
    },
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: APPROVAL_QUEUE_QUERY_KEY }),
  });
  const reload = useMutation({
    mutationFn: refetch,
    networkMode: "always",
    onSuccess: onReloaded,
  });

  // Any load that starts after a refusal replaces it, not only the form's own reload.
  const isRefused = decide.isError && refusedAt > draft.loadStartedAt;
  const problem: DecisionProblem | null = isRefused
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
    <>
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
          {draft.isSelfApproval && !isApproveBlocked && (
            <p className="text-[14px] text-muted-foreground">
              {translate("crm.approvals.self_approval_notice")}
            </p>
          )}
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
            <Actions>
              <Button
                type="button"
                className={approveClassName}
                disabled={decide.isPending}
                onClick={() => decide.mutate("approved")}
              >
                {isBatch
                  ? translate("crm.approvals.approve_all", {
                      count: recipientCount,
                    })
                  : translate("crm.approvals.approve")}
              </Button>
              {reject(rejectClassName)}
            </Actions>
          )}
        </>
      )}
    </>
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
