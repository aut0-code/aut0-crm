import { CircleCheck, RefreshCw } from "lucide-react";
import { useTranslate } from "ra-core";
import { useRef, type ReactNode } from "react";
import { Link } from "react-router";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { MobileContent } from "../layout/MobileContent";
import MobileHeader from "../layout/MobileHeader";
import { MobileTitle } from "../misc/MobileTitle";
import {
  AlertBanner,
  EmptyState,
  ListSkeleton,
  useDateLabel,
} from "../misc/redesign";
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
  const { queue, error, isFetching, refetch } = useApprovalQueue();

  return (
    <ApprovalPage title={translate("crm.approvals.title")}>
      {queue && !error ? (
        <>
          <QueueSection
            title={translate("crm.approvals.pending")}
            items={queue.pending}
            isFetching={isFetching}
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

export type ApprovalLinkState = { isFromQueue?: boolean } | null;

const FROM_QUEUE: ApprovalLinkState = { isFromQueue: true };

const QueueSection = ({
  title,
  items,
  isFetching = false,
}: {
  title: string;
  items: ApprovalQueueItem[];
  isFetching?: boolean;
}) => {
  const translate = useTranslate();
  return (
    <section aria-label={title} className="flex flex-col gap-3">
      <h2 className="text-lg leading-[1.45] font-semibold">{title}</h2>
      {items.length === 0 && isFetching ? (
        <ListSkeleton aria-label={translate("crm.common.loading")} />
      ) : items.length === 0 ? (
        <EmptyState
          icon={CircleCheck}
          title={translate("crm.approvals.empty")}
          description={translate("crm.approvals.empty_description")}
        />
      ) : (
        <ul className="-mx-4 border-t bg-card leading-[1.45] text-card-foreground">
          {items.map((item) => (
            <li key={item.draftId}>
              <Link
                to={`${ApprovalQueue.path}/${item.draftId}`}
                state={FROM_QUEUE}
                className="flex flex-col gap-[5px] border-b px-4 py-3.5 hover:bg-panel focus-visible:-outline-offset-2"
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
};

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
  decision: { decision, approver, decidedAt, isSelfApproval, isByCurrentUser },
}: {
  decision: ApprovalDecision;
}) => {
  const translate = useTranslate();
  const formatDate = useDateLabel();
  const selfApprovalKey = isByCurrentUser
    ? "self_approved_by_you"
    : "self_approved_by";
  const key = isSelfApproval ? selfApprovalKey : `${decision}_by`;
  return translate(`crm.approvals.${key}`, {
    name: approver,
    date: formatDate(decidedAt, { inline: true }),
  });
};

export const ApprovalPage = ({
  title,
  back,
  hasSearch,
  children,
}: {
  title: string;
  back?: ReactNode;
  hasSearch?: boolean;
  children: ReactNode;
}) => (
  <>
    <MobileHeader hasSearch={hasSearch}>
      {back}
      <div className="flex min-w-0 flex-1">
        <MobileTitle>{title}</MobileTitle>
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
