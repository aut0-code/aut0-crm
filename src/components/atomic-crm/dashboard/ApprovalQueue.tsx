import { differenceInCalendarDays } from "date-fns";
import { RefreshCw } from "lucide-react";
import { useTranslate } from "ra-core";
import { useRef, type ReactNode } from "react";
import { Link } from "react-router";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { MobileContent } from "../layout/MobileContent";
import MobileHeader from "../layout/MobileHeader";
import { RelativeDate } from "../misc/RelativeDate";
import { AlertBanner, ListSkeleton, useDateLabel } from "../misc/redesign";
import { StatusChip } from "../misc/redesign/StatusChip";
import {
  QUEUE_SECTION_LIMIT,
  type ApprovalDecision,
  type ApprovalQueueItem,
} from "../providers/supabase/approval-queue";
import { useApprovalQueue } from "./useApprovalQueue";

const SHOWN_ADDRESS_COUNT = 2;

export const ApprovalQueue = () => {
  const translate = useTranslate();
  const { queue, error, refetch } = useApprovalQueue();

  return (
    <ApprovalPage title={translate("crm.approvals.title")}>
      {queue ? (
        <>
          <QueueSection
            title={translate("crm.approvals.pending")}
            empty={translate("crm.approvals.empty")}
            items={queue.pending}
          />
          {queue.decided.length > 0 && (
            <QueueSection
              title={translate("crm.approvals.decided")}
              items={queue.decided}
            />
          )}
        </>
      ) : (
        <ApprovalLoadStatus
          error={error}
          message={translate("crm.approvals.load_error")}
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
}) => (
  <section aria-label={title} className="flex flex-col gap-3">
    <h2 className="text-xl font-semibold">{title}</h2>
    {items.length === 0 ? (
      <p className="text-muted-foreground">{empty}</p>
    ) : (
      <ul className="flex flex-col gap-3">
        {items.map((item) => (
          <li key={item.draftId}>
            <Link
              to={`${ApprovalQueue.path}/${item.draftId}`}
              className="flex flex-col gap-1 rounded-xl bg-card p-4 text-card-foreground ring-1 ring-foreground/10 wrap-anywhere hover:bg-muted"
            >
              <QueueItemText item={item} />
            </Link>
          </li>
        ))}
      </ul>
    )}
    <QueueLimit count={items.length} />
  </section>
);

export const QueueLimit = ({
  count,
  className,
}: {
  count: number;
  className?: string;
}) => {
  const translate = useTranslate();
  if (count < QUEUE_SECTION_LIMIT) return null;
  return (
    <p className={cn("text-sm text-muted-foreground", className)}>
      {translate("crm.approvals.limit", { limit: QUEUE_SECTION_LIMIT })}
    </p>
  );
};

export const QueueItemText = ({
  item,
  isOpen = false,
}: {
  item: ApprovalQueueItem;
  isOpen?: boolean;
}) => {
  const translate = useTranslate();
  const { subject, recipientCount, addressPreview, decision } = item;
  const addresses = addressPreview.slice(0, SHOWN_ADDRESS_COUNT);
  const hiddenCount = recipientCount - addresses.length;
  return (
    <>
      <span
        className={cn("text-[15px]", isOpen ? "font-semibold" : "font-medium")}
      >
        {subject || translate("crm.approvals.text")}
      </span>
      <span className="text-[14px] text-foreground-soft">
        {translate("crm.approvals.queue_recipients", {
          smart_count: recipientCount,
          addresses: [
            addresses.join(", "),
            hiddenCount > 0 &&
              translate("crm.approvals.more_recipients", {
                count: hiddenCount,
              }),
          ]
            .filter(Boolean)
            .join(" "),
        })}
      </span>
      <span className="text-[13px] text-muted-foreground">
        {decision ? (
          <DecidedLine decision={decision} />
        ) : (
          <PreparedLine item={item} />
        )}
      </span>
      {decision && (
        <StatusChip
          meaning={decision.decision}
          label={translate(`crm.approvals.${decision.decision}`)}
          className="self-start"
        />
      )}
    </>
  );
};

const PreparedLine = ({
  item: { versionNumber, preparer, preparedAt },
}: {
  item: ApprovalQueueItem;
}) => {
  const translate = useTranslate();
  const formatDate = useDateLabel();
  const daysAgo = differenceInCalendarDays(new Date(), preparedAt);
  const key =
    daysAgo === 0
      ? "prepared_today"
      : daysAgo === 1
        ? "prepared_yesterday"
        : "prepared_on";
  return translate(`crm.approvals.${key}`, {
    number: versionNumber,
    name: preparer,
    date: formatDate(preparedAt, { inline: true }),
  });
};

const DecidedLine = ({
  decision: { decision, approver, decidedAt },
}: {
  decision: ApprovalDecision;
}) => {
  const translate = useTranslate();
  const formatDate = useDateLabel();
  return translate(`crm.approvals.${decision}_by`, {
    name: approver,
    date: formatDate(decidedAt, { inline: true }),
  });
};

export const ApprovalPage = ({
  title,
  back,
  children,
}: {
  title: string;
  back?: ReactNode;
  children: ReactNode;
}) => (
  <>
    <MobileHeader>
      {back}
      <div className="flex min-w-0 flex-1">
        <h1 className="text-xl font-semibold">{title}</h1>
      </div>
    </MobileHeader>
    <MobileContent>
      <div className="flex flex-col gap-6">{children}</div>
    </MobileContent>
  </>
);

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
        <AlertBanner
          tone="error"
          action={
            <Button
              variant="secondary"
              onClick={() => {
                // Retry disappears once used, which would lose the keyboard focus.
                containerRef.current?.focus();
                onRetry();
              }}
            >
              <RefreshCw />
              {translate("crm.common.retry")}
            </Button>
          }
        >
          {message}
        </AlertBanner>
      ) : (
        <ListSkeleton aria-label={translate("crm.common.loading")} />
      )}
    </div>
  );
};

export const RecipientCount = ({ count }: { count: number }) =>
  useTranslate()("crm.approvals.recipient_count", {
    smart_count: count,
  });

export const Version = ({ number }: { number: number }) =>
  useTranslate()("crm.approvals.version", { number });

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
    return <Badge>{translate("crm.approvals.approved")}</Badge>;
  }
  return decision === "rejected" ? (
    <Badge variant="destructive">{translate("crm.approvals.rejected")}</Badge>
  ) : (
    <Badge variant="outline">{translate("crm.approvals.pending")}</Badge>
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
          })}
        </span>
      )}
    </span>
  );
};
