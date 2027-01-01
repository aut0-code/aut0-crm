import { useQueryClient } from "@tanstack/react-query";
import { CircleCheck, ListFilter } from "lucide-react";
import { useTranslate } from "ra-core";
import {
  Link,
  Navigate,
  Outlet,
  useLocation,
  useMatch,
  useOutletContext,
} from "react-router";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { EmptyState, ListSkeleton } from "../misc/redesign";
import { PageTitle } from "../misc/redesign/PageTitle";
import type { ApprovalFilters as Filters } from "../providers/supabase/approval-filters";
import {
  APPROVAL_QUEUE_QUERY_KEY,
  getQueueSections,
  type ApprovalQueueData,
  type ApprovalQueueItem,
} from "../providers/supabase/approval-queue";
import { ApprovalFilters } from "./ApprovalFilters";
import {
  ApprovalLoadStatus,
  ApprovalQueue,
  QueueItemText,
  QueueLimit,
} from "./ApprovalQueue";
import { useApprovalFilters } from "./useApprovalFilters";
import { useApprovalQueue } from "./useApprovalQueue";

type SplitContext = { hasListError: boolean };

export const ApprovalsSplit = () => {
  const translate = useTranslate();
  const queryClient = useQueryClient();
  const { filters, setFilters } = useApprovalFilters();
  const { queue, error } = useApprovalQueue(filters);
  // FirstPendingRedirect reads the queue without the filters, which can fail too.
  const retryQueues = () =>
    queryClient.refetchQueries({
      queryKey: APPROVAL_QUEUE_QUERY_KEY,
      type: "active",
    });

  return (
    <div className="flex flex-col gap-6">
      <ApprovalFilters />
      <PageTitle
        title={translate("crm.approvals.title")}
        subtitle={translate("crm.approvals.subtitle")}
      />
      <div className="flex flex-wrap items-start gap-6">
        <div className="min-w-0 flex-[1_1_320px]">
          {queue && !error ? (
            <QueuePanel
              queue={queue}
              filters={filters}
              onClearFilters={() => setFilters({})}
            />
          ) : (
            <ApprovalLoadStatus
              error={error}
              message={translate("crm.approvals.load_error")}
              onRetry={retryQueues}
            />
          )}
        </div>
        <section
          aria-label={translate("crm.approvals.draft_title")}
          className="flex min-w-0 flex-[2.2_1_560px] flex-col gap-6 wrap-anywhere"
        >
          <Outlet
            context={{ hasListError: error !== null } satisfies SplitContext}
          />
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
  const { hasListError } = useOutletContext<SplitContext>();
  const { queue, error, isFetching, refetch } = useApprovalQueue();
  const { search } = useLocation();

  if (error && !isFetching) {
    // The list beside it already shows the error, and its Retry reloads both.
    return hasListError ? null : (
      <ApprovalLoadStatus
        error={error}
        message={translate("crm.approvals.load_error")}
        onRetry={refetch}
      />
    );
  }
  // The cached queue can miss a new draft, or name one that was already decided.
  if (!queue || isFetching) {
    return <ListSkeleton aria-label={translate("crm.common.loading")} />;
  }
  if (queue.pending.length === 0) {
    return (
      <EmptyState
        icon={CircleCheck}
        title={translate("crm.approvals.empty")}
        description={translate("crm.approvals.empty_description")}
      />
    );
  }
  return (
    <Navigate
      to={{
        pathname: `${ApprovalQueue.path}/${queue.pending[0].draftId}`,
        search,
      }}
      replace
    />
  );
};

const QueuePanel = ({
  queue,
  filters,
  onClearFilters,
}: {
  queue: ApprovalQueueData;
  filters: Filters;
  onClearFilters: () => void;
}) => {
  const translate = useTranslate();
  const isFiltered = Object.keys(filters).length > 0;
  const { hasPending, hasDecided } = getQueueSections(filters);

  if (isFiltered && queue.pending.length + queue.decided.length === 0) {
    return (
      <EmptyState
        icon={ListFilter}
        title={translate("crm.approvals.filters.no_match")}
        description={translate("crm.approvals.filters.no_match_description")}
        actions={
          <Button variant="secondary" onClick={onClearFilters}>
            {translate("crm.approvals.filters.clear")}
          </Button>
        }
      />
    );
  }
  return (
    <div
      data-region="queue"
      className="overflow-hidden rounded-xl border bg-card leading-[1.45] text-card-foreground"
    >
      <div className="-mb-px">
        {hasPending && (
          <PanelSection
            title={translate("crm.approvals.pending")}
            count={queue.pending.length}
            items={queue.pending}
          />
        )}
        {hasDecided && queue.decided.length > 0 && (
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
  const { search } = useLocation();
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
                to={{
                  pathname: `${ApprovalQueue.path}/${item.draftId}`,
                  search,
                }}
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
