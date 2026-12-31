import { CircleCheck } from "lucide-react";
import { useTranslate } from "ra-core";
import { Link, Navigate, Outlet, useMatch } from "react-router";

import { cn } from "@/lib/utils";
import { EmptyState, ListSkeleton } from "../misc/redesign";
import { PageTitle } from "../misc/redesign/PageTitle";
import type {
  ApprovalQueueData,
  ApprovalQueueItem,
} from "../providers/supabase/approval-queue";
import {
  ApprovalLoadStatus,
  ApprovalQueue,
  QueueItemText,
  QueueLimit,
} from "./ApprovalQueue";
import { useApprovalQueue } from "./useApprovalQueue";

export const ApprovalsSplit = () => {
  const translate = useTranslate();
  const { queue, error, refetch } = useApprovalQueue();

  return (
    <div className="flex flex-col gap-6">
      <PageTitle
        title={translate("crm.approvals.title")}
        subtitle={translate("crm.approvals.subtitle")}
      />
      <div className="flex flex-wrap items-start gap-6">
        <div className="min-w-0 flex-[1_1_320px]">
          {queue ? (
            <QueuePanel queue={queue} />
          ) : (
            <ApprovalLoadStatus
              error={error}
              message={translate("crm.approvals.load_error")}
              onRetry={refetch}
            />
          )}
        </div>
        <section
          aria-label={translate("crm.approvals.draft_title")}
          className="flex min-w-0 flex-[2.2_1_560px] flex-col gap-6 wrap-anywhere"
        >
          <Outlet />
        </section>
      </div>
    </div>
  );
};

/**
 * Puts the first pending draft in the address, so the draft stays open when a
 * decision moves it to Decided and another one becomes the first.
 */
export const FirstPendingRedirect = () => {
  const translate = useTranslate();
  const { queue, error, isFetching } = useApprovalQueue();

  if (!queue && error && !isFetching) return null;
  if (queue && queue.pending.length === 0) {
    return (
      <EmptyState
        icon={CircleCheck}
        title={translate("crm.approvals.empty")}
        description={translate("crm.approvals.empty_description")}
      />
    );
  }
  // The cached queue can name a draft that someone else already decided.
  if (!queue || isFetching) {
    return <ListSkeleton aria-label={translate("crm.common.loading")} />;
  }
  return (
    <Navigate
      to={`${ApprovalQueue.path}/${queue.pending[0].draftId}`}
      replace
    />
  );
};

const QueuePanel = ({ queue }: { queue: ApprovalQueueData }) => {
  const translate = useTranslate();
  return (
    <div
      data-region="queue"
      className="overflow-hidden rounded-xl border bg-card leading-[1.45] text-card-foreground"
    >
      <div className="-mb-px">
        <PanelSection
          title={translate("crm.approvals.pending")}
          count={queue.pending.length}
          items={queue.pending}
        />
        {queue.decided.length > 0 && (
          <PanelSection
            title={translate("crm.approvals.decided")}
            items={queue.decided}
          />
        )}
      </div>
    </div>
  );
};

const PanelSection = ({
  title,
  count,
  items,
}: {
  title: string;
  count?: number;
  items: ApprovalQueueItem[];
}) => {
  const openDraftId = useMatch(`${ApprovalQueue.path}/:id`)?.params.id;
  return (
    <section aria-label={title} className="group">
      <h2 className="border-b px-4 py-3.5 text-base leading-[1.45] font-semibold group-not-first:pt-4.5">
        {title}
        {count !== undefined && (
          <>
            {" "}
            <span className="font-normal text-muted-foreground">{count}</span>
          </>
        )}
      </h2>
      <ul>
        {items.map((item) => {
          const isOpen = String(item.draftId) === openDraftId;
          return (
            <li key={item.draftId}>
              <Link
                to={`${ApprovalQueue.path}/${item.draftId}`}
                state={{ _scrollToTop: true }}
                aria-current={isOpen || undefined}
                className={cn(
                  "flex flex-col gap-[5px] border-b px-4 py-3.5 wrap-anywhere focus-visible:-outline-offset-2",
                  isOpen ? "bg-selected" : "hover:bg-panel",
                )}
              >
                <QueueItemText item={item} isOpen={isOpen} />
              </Link>
            </li>
          );
        })}
      </ul>
      <QueueLimit count={items.length} className="border-b px-4 py-3.5" />
    </section>
  );
};
