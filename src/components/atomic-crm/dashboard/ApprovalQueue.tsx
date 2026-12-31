import { RefreshCw } from "lucide-react";
import { useTranslate } from "ra-core";
import { useRef, type ReactNode } from "react";
import { Link } from "react-router";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { MobileContent } from "../layout/MobileContent";
import MobileHeader from "../layout/MobileHeader";
import { AlertBanner, ListSkeleton, useDateLabel } from "../misc/redesign";
import { StatusChip } from "../misc/redesign/StatusChip";
import {
  QUEUE_SECTION_LIMIT,
  type ApprovalDecision,
  type ApprovalQueueItem,
} from "../providers/supabase/approval-queue";
import { useApprovalQueue } from "./useApprovalQueue";
import { usePreparedLine } from "./useApprovalSentences";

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

const PreparedLine = ({ item }: { item: ApprovalQueueItem }) =>
  usePreparedLine(item);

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
