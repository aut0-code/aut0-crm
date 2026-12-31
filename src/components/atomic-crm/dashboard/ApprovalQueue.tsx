import { useQuery } from "@tanstack/react-query";
import { useTranslate } from "ra-core";
import { useRef, type ReactNode } from "react";
import { Link } from "react-router";

import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { useIsMobile } from "@/hooks/use-mobile";
import { LoadError } from "../companies/AccountLinks";
import {
  isSupabaseBackend,
  useRejectExpiredSession,
} from "../companies/useAccountLinks";
import { MobileContent } from "../layout/MobileContent";
import MobileHeader from "../layout/MobileHeader";
import { RelativeDate } from "../misc/RelativeDate";
import {
  APPROVAL_QUEUE_QUERY_KEY,
  fetchApprovalQueue,
  QUEUE_SECTION_LIMIT,
  refreshPendingApprovalCount,
  type ApprovalDecision,
  type ApprovalQueueData,
  type ApprovalQueueItem,
} from "../providers/supabase/approval-queue";

const EMPTY_QUEUE: ApprovalQueueData = { pending: [], decided: [] };

export const ApprovalQueue = () => {
  const translate = useTranslate();
  const rejectExpiredSession = useRejectExpiredSession();
  const hasBackend = isSupabaseBackend();
  const { data, error, refetch } = useQuery({
    queryKey: APPROVAL_QUEUE_QUERY_KEY,
    queryFn: async ({ client }) => {
      const loaded = await fetchApprovalQueue().catch(rejectExpiredSession);
      refreshPendingApprovalCount(client);
      return loaded;
    },
    enabled: hasBackend,
    // The Supabase client already retries dropped requests.
    retry: false,
    meta: { persist: false },
  });
  const queue = hasBackend ? data : EMPTY_QUEUE;

  return (
    <ApprovalPage title={translate("crm.approvals.title", { _: "Approvals" })}>
      {queue ? (
        <>
          <QueueSection
            title={translate("crm.approvals.pending", { _: "Pending" })}
            empty={translate("crm.approvals.empty", {
              _: "No drafts are waiting for approval",
            })}
            items={queue.pending}
          />
          {queue.decided.length > 0 && (
            <QueueSection
              title={translate("crm.approvals.decided", { _: "Decided" })}
              items={queue.decided}
            />
          )}
        </>
      ) : (
        <ApprovalLoadStatus
          error={error}
          message={translate("crm.approvals.load_error", {
            _: "Approvals could not be loaded.",
          })}
          onRetry={refetch}
        />
      )}
    </ApprovalPage>
  );
};

ApprovalQueue.path = "/approvals";

const QueueSection = ({
  title,
  empty,
  items,
}: {
  title: string;
  empty?: string;
  items: ApprovalQueueItem[];
}) => {
  const translate = useTranslate();
  return (
    <section aria-label={title} className="flex flex-col gap-3">
      <h2 className="text-xl font-semibold">{title}</h2>
      {items.length === 0 ? (
        <p className="text-muted-foreground">{empty}</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {items.map((item) => (
            <li key={item.draftId}>
              <QueueItem item={item} />
            </li>
          ))}
        </ul>
      )}
      {items.length >= QUEUE_SECTION_LIMIT && (
        <p className="text-sm text-muted-foreground">
          {translate("crm.approvals.limit", {
            limit: QUEUE_SECTION_LIMIT,
            _: "Only the newest %{limit} drafts are shown.",
          })}
        </p>
      )}
    </section>
  );
};

const QueueItem = ({ item }: { item: ApprovalQueueItem }) => {
  const translate = useTranslate();
  const hiddenCount = item.recipientCount - item.addressPreview.length;
  return (
    <Link
      to={`${ApprovalQueue.path}/${item.draftId}`}
      className="flex flex-col gap-1 rounded-xl bg-card p-4 text-sm text-card-foreground ring-1 ring-foreground/10 wrap-anywhere hover:bg-muted"
    >
      {item.subject && (
        <span className="text-base font-medium text-primary">
          {item.subject}
        </span>
      )}
      <span>
        <RecipientCount count={item.recipientCount} />
        {": "}
        {item.addressPreview.join(", ")}
        {hiddenCount > 0 &&
          ` ${translate("crm.approvals.more_recipients", {
            count: hiddenCount,
            _: "and %{count} more",
          })}`}
      </span>
      <PreparedBy version={item} />
      {item.decision && <DecisionSummary decision={item.decision} />}
    </Link>
  );
};

export const ApprovalPage = ({
  title,
  back,
  children,
}: {
  title: string;
  back?: { mobile: ReactNode; desktop: ReactNode };
  children: ReactNode;
}) => {
  const isMobile = useIsMobile();
  const heading = (className: string) => (
    <h1 className={`${className} font-semibold`}>{title}</h1>
  );
  if (isMobile) {
    return (
      <>
        <MobileHeader>
          {back?.mobile}
          <div className="flex flex-1 min-w-0">{heading("text-xl")}</div>
        </MobileHeader>
        <MobileContent>
          <div className="flex flex-col gap-6">{children}</div>
        </MobileContent>
      </>
    );
  }
  return (
    <div className="mx-auto my-4 flex max-w-3xl flex-col gap-6">
      {back?.desktop}
      {heading("text-3xl")}
      {children}
    </div>
  );
};

export const ApprovalLoadStatus = ({
  error,
  message,
  onRetry,
}: {
  error: Error | null;
  message: string;
  onRetry: () => void;
}) => {
  const translate = useTranslate();
  const containerRef = useRef<HTMLDivElement>(null);
  return (
    <div ref={containerRef} tabIndex={-1}>
      {error ? (
        <LoadError
          message={message}
          onRetry={() => {
            // Retry disappears once used, which would lose the keyboard focus.
            containerRef.current?.focus();
            onRetry();
          }}
        />
      ) : (
        <div
          role="status"
          aria-label={translate("crm.common.loading")}
          className="flex flex-col gap-3"
        >
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
        </div>
      )}
    </div>
  );
};

export const RecipientCount = ({ count }: { count: number }) =>
  useTranslate()("crm.approvals.recipient_count", {
    smart_count: count,
    _: "%{smart_count} recipient |||| %{smart_count} recipients",
  });

export const Version = ({ number }: { number: number }) =>
  useTranslate()("crm.approvals.version", { number, _: "Version %{number}" });

export const PreparedBy = ({
  version: { versionNumber, preparer, preparedAt },
}: {
  version: Pick<ApprovalQueueItem, "versionNumber" | "preparer" | "preparedAt">;
}) => {
  const translate = useTranslate();
  return (
    <span className="text-muted-foreground">
      <Version number={versionNumber} />
      {" · "}
      {translate("crm.approvals.prepared_by", {
        name: preparer,
        _: "Prepared by %{name}",
      })}
      {" · "}
      <time dateTime={preparedAt}>
        <RelativeDate date={preparedAt} />
      </time>
    </span>
  );
};

export const DecisionBadge = ({
  decision,
}: {
  decision: ApprovalDecision["decision"] | undefined;
}) => {
  const translate = useTranslate();
  if (decision === "approved") {
    return (
      <Badge>{translate("crm.approvals.approved", { _: "Approved" })}</Badge>
    );
  }
  return decision === "rejected" ? (
    <Badge variant="destructive">
      {translate("crm.approvals.rejected", { _: "Rejected" })}
    </Badge>
  ) : (
    <Badge variant="outline">
      {translate("crm.approvals.pending", { _: "Pending" })}
    </Badge>
  );
};

export const DecisionSummary = ({
  decision: { decision, versionNumber, approver, decidedAt, reason },
}: {
  decision: ApprovalDecision;
}) => {
  const translate = useTranslate();
  return (
    <span className="mt-2 flex flex-col gap-1">
      <span className="flex flex-wrap items-center gap-2">
        <DecisionBadge decision={decision} />
        <span>
          <Version number={versionNumber} />
          {" · "}
          {translate("crm.approvals.decided_by", {
            name: approver,
            _: "Decided by %{name}",
          })}
          {" · "}
          <time dateTime={decidedAt}>
            <RelativeDate date={decidedAt} />
          </time>
        </span>
      </span>
      {reason && (
        <span className="whitespace-pre-wrap">
          {translate("crm.approvals.reason", {
            reason,
            _: "Reason: %{reason}",
          })}
        </span>
      )}
    </span>
  );
};
