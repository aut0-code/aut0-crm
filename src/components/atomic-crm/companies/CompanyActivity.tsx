import { History } from "lucide-react";
import { useGetList, useTranslate } from "ra-core";
import { useRef } from "react";

import { RecordTimeline } from "../activity/RecordTimeline";
import { TimelineEntry } from "../activity/TimelineEntry";
import { EmptyState, ListSkeleton } from "../misc/redesign";
import { SectionCard } from "../misc/redesign/SectionCard";
import type {
  Company,
  CompanyTimelineEntry,
  CompanyTimelineFilter,
} from "../types";
import { RetryBanner } from "./CompanyRoster";

const RECENT_ENTRIES = 3;
const KINDS_LEFT_OUT = "(draft,deal_added,deal_note)";

export const CompanyActivity = ({ company }: { company: Company }) => (
  <RecordTimeline subject={{ kind: "company", record: company }} />
);

export const CompanyRecentActivity = ({ company }: { company: Company }) => {
  const translate = useTranslate();
  const cardRef = useRef<HTMLDivElement>(null);
  const filter: CompanyTimelineFilter = {
    company_id: company.id,
    "entry_kind@not.in": KINDS_LEFT_OUT,
  };
  const {
    data: entries = [],
    error,
    isPending,
    refetch,
  } = useGetList<CompanyTimelineEntry>("company_timeline", {
    filter,
    pagination: { page: 1, perPage: RECENT_ENTRIES },
  });

  return (
    <SectionCard
      ref={cardRef}
      tabIndex={-1}
      data-region="recent-activity"
      className="outline-none"
      title={translate("crm.companies.recent_activity.title")}
    >
      {isPending && (
        <ListSkeleton
          className="mt-4 rounded-none border-0 p-0"
          aria-label={translate("crm.companies.timeline.loading")}
        />
      )}
      {error && (
        <div className="mt-4">
          <RetryBanner
            message={translate("crm.companies.timeline.load_error")}
            onRetry={() => {
              cardRef.current?.focus();
              refetch();
            }}
          />
        </div>
      )}
      {!isPending && !error && entries.length === 0 && (
        <EmptyState
          className="mt-4 rounded-none border-0 p-0"
          icon={History}
          title={translate("crm.companies.timeline.empty")}
          description={translate(
            "crm.companies.recent_activity.empty_description",
          )}
        />
      )}
      {entries.length > 0 && (
        <ol className="mt-4 mb-0 list-none p-0 wrap-anywhere">
          {entries.map((entry) => (
            <TimelineEntry key={entry.id} entry={entry} regionRef={cardRef} />
          ))}
        </ol>
      )}
    </SectionCard>
  );
};
