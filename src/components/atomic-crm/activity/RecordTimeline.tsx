import uniqBy from "lodash/uniqBy";
import { History, ListFilter, RefreshCw } from "lucide-react";
import {
  InfiniteListBase,
  useInfinitePaginationContext,
  useListContext,
  useTranslate,
} from "ra-core";
import { useRef, useState, type ReactNode, type RefObject } from "react";

import { Button } from "@/components/ui/button";

import { AlertBanner, EmptyState, ListSkeleton } from "../misc/redesign";
import { SegmentedControl } from "../misc/redesign/SegmentedControl";
import { useNextPage } from "../misc/useNextPage";
import type {
  Company,
  CompanyTimelineFilter,
  Contact,
  ContactTimelineFilter,
  TimelineEntryRecord,
} from "../types";
import { TimelineEntry } from "./TimelineEntry";
import { useDraftDecisions } from "./useDraftDecisions";

const PAGE_SIZE = 20;
const FILTERS = ["all", "note", "outreach"] as const;

type TimelineFilter = (typeof FILTERS)[number];

export type TimelineSubject =
  { kind: "contact"; record: Contact } | { kind: "company"; record: Company };

const COPY: Record<TimelineSubject["kind"], string> = {
  contact: "crm.contacts.timeline",
  company: "crm.companies.timeline",
};

const toListFilter = (
  { kind, record }: TimelineSubject,
  filter: TimelineFilter,
): ContactTimelineFilter | CompanyTimelineFilter => ({
  ...(kind === "contact"
    ? { contact_id: record.id, "entry_kind@neq": "contact_added" }
    : { company_id: record.id }),
  ...(filter !== "all" && { entry_group: filter }),
});

export const RecordTimeline = ({
  subject,
  composer,
  hasToolbar = true,
}: {
  subject: TimelineSubject;
  /** Rendered in the list context, so that a saved note refreshes the timeline. */
  composer?: ReactNode;
  hasToolbar?: boolean;
}) => {
  const translate = useTranslate();
  const copy = COPY[subject.kind];
  const [filter, setFilter] = useState<TimelineFilter>("all");
  const regionRef = useRef<HTMLDivElement>(null);

  return (
    <InfiniteListBase
      resource={`${subject.kind}_timeline`}
      filter={toListFilter(subject, filter)}
      perPage={PAGE_SIZE}
      disableSyncWithLocation
      storeKey={false}
      queryOptions={{
        onError: () => {
          /** The region shows the error itself */
        },
      }}
    >
      {composer}
      <div
        ref={regionRef}
        tabIndex={-1}
        data-region="timeline"
        className="flex min-w-0 flex-col gap-[18px] outline-none"
      >
        {hasToolbar && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-[18px] leading-[1.45] font-semibold">
              {translate(`${copy}.title`)}
            </h2>
            <SegmentedControl
              aria-label={translate(`${copy}.filter_label`)}
              options={FILTERS.map((value) => ({
                value,
                label: translate(`crm.contacts.timeline.filters.${value}`),
              }))}
              value={filter}
              onChange={setFilter}
            />
          </div>
        )}
        <TimelineEntries
          subject={subject}
          isFiltered={filter !== "all"}
          onShowAll={() => {
            setFilter("all");
            regionRef.current?.focus();
          }}
          regionRef={regionRef}
        />
      </div>
    </InfiniteListBase>
  );
};

const TimelineEntries = ({
  subject,
  isFiltered,
  onShowAll,
  regionRef,
}: {
  subject: TimelineSubject;
  isFiltered: boolean;
  onShowAll: () => void;
  regionRef: RefObject<HTMLDivElement | null>;
}) => {
  const translate = useTranslate();
  const copy = COPY[subject.kind];
  const { data, error, isPending, refetch } =
    useListContext<TimelineEntryRecord>();
  const { hasNextPage } = useInfinitePaginationContext();
  const { loadNextPage, isNextPageError } = useNextPage();
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  // An entry added while the pages are read moves the last one of a page to the next page.
  const entries = uniqBy(data ?? [], "id");
  const draftDecisions = useDraftDecisions(entries);

  // Pages count from the newest entry. One deleted since they were read moves the first entry
  // of the next page into a page that is already loaded, so those are read again first.
  const showMore = async () => {
    setIsLoadingMore(true);
    const refreshed = await refetch();
    if (refreshed && !refreshed.isError) await loadNextPage();
    setIsLoadingMore(false);
  };

  if (isPending) {
    return <ListSkeleton aria-label={translate(`${copy}.loading`)} />;
  }
  return (
    <>
      {error && (
        <AlertBanner
          tone="error"
          action={
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                regionRef.current?.focus();
                if (isNextPageError) showMore();
                else refetch();
              }}
            >
              <RefreshCw aria-hidden />
              {translate("crm.common.retry")}
            </Button>
          }
        >
          {translate(`${copy}.load_error`)}
        </AlertBanner>
      )}
      {!error && entries.length === 0 && (
        <TimelineEmpty
          copy={copy}
          isFiltered={isFiltered}
          onShowAll={onShowAll}
        />
      )}
      {entries.length > 0 && (
        <ol className="m-0 list-none p-0 wrap-anywhere">
          {entries.map((entry) => (
            <TimelineEntry
              key={entry.id}
              entry={entry}
              contact={subject.kind === "contact" ? subject.record : undefined}
              draftDecision={
                entry.draft_id === null
                  ? undefined
                  : draftDecisions.get(entry.draft_id)
              }
              regionRef={regionRef}
            />
          ))}
        </ol>
      )}
      {!error && hasNextPage && (
        <Button
          type="button"
          variant="outline"
          className="self-start"
          disabled={isLoadingMore}
          onClick={showMore}
        >
          {translate("crm.contacts.timeline.show_more")}
        </Button>
      )}
    </>
  );
};

const TimelineEmpty = ({
  copy,
  isFiltered,
  onShowAll,
}: {
  copy: string;
  isFiltered: boolean;
  onShowAll: () => void;
}) => {
  const translate = useTranslate();
  if (!isFiltered) {
    return (
      <EmptyState
        icon={History}
        title={translate(`${copy}.empty`)}
        description={translate(`${copy}.empty_description`)}
      />
    );
  }
  return (
    <EmptyState
      icon={ListFilter}
      title={translate("crm.contacts.timeline.no_match")}
      description={translate("crm.contacts.timeline.no_match_description")}
      actions={
        <Button type="button" variant="outline" onClick={onShowAll}>
          {translate("crm.contacts.timeline.show_all")}
        </Button>
      }
    />
  );
};
