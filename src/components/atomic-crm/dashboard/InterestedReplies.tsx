import { useQuery } from "@tanstack/react-query";
import { subDays } from "date-fns";
import uniqBy from "lodash/uniqBy";
import { RefreshCw } from "lucide-react";
import {
  useDataProvider,
  useTranslate,
  type DataProvider,
  type Identifier,
  type RaRecord,
} from "ra-core";
import { useRef } from "react";
import { Link } from "react-router";

import { Button } from "@/components/ui/button";

import { CompanyAvatar } from "../companies/CompanyAvatar";
import { isSupabaseBackend } from "../companies/useAccountLinks";
import { Avatar } from "../contacts/Avatar";
import { useContactLabel } from "../contacts/useContactLabel";
import { AlertBanner, ListSkeleton, useDateLabel } from "../misc/redesign";
import { SectionCard } from "../misc/redesign/SectionCard";
import { StatusChip } from "../misc/redesign/StatusChip";
import type { Company, Contact } from "../types";

const SHOWN_REPLIES = 2;
const SHOWN_DAYS = 30;
const PAGE_SIZE = 50;
const AVATAR_SIZE = 36;
const REPLY_COLUMNS = [
  "id",
  "contact_id",
  "company_id",
  "interest",
  "occurred_at",
  "summary",
];

type InterestEvent = {
  id: Identifier;
  contact_id: Identifier | null;
  company_id: Identifier | null;
  interest: "expressed" | "meeting_accepted";
  occurred_at: string;
  summary: string;
};

type InterestedReply = { event: InterestEvent } & (
  { kind: "contact"; contact: Contact } | { kind: "company"; company: Company }
);

const getSubject = ({ contact_id, company_id }: InterestEvent) =>
  contact_id === null ? `companies/${company_id}` : `contacts/${contact_id}`;

const readNewestEvents = async (
  dataProvider: DataProvider,
  since: string,
  page = 1,
  newer: InterestEvent[] = [],
): Promise<InterestEvent[]> => {
  const { data } = await dataProvider.getList<InterestEvent>(
    "crm_activity_events",
    {
      filter: {
        "interest@in": "(expressed,meeting_accepted)",
        "occurred_at@gte": since,
      },
      pagination: { page, perPage: PAGE_SIZE },
      // ra-data-postgrest sorts on one field, so the id tie-break is part of it
      sort: { field: "occurred_at.desc,id", order: "DESC" },
      meta: { columns: REPLY_COLUMNS },
    },
  );
  const events = uniqBy([...newer, ...data], getSubject);
  return events.length >= SHOWN_REPLIES || data.length < PAGE_SIZE
    ? events.slice(0, SHOWN_REPLIES)
    : readNewestEvents(dataProvider, since, page + 1, events);
};

const readById = async <RecordType extends RaRecord>(
  dataProvider: DataProvider,
  resource: string,
  ids: Identifier[],
): Promise<Map<Identifier, RecordType>> => {
  if (!ids.length) return new Map();
  const { data } = await dataProvider.getMany<RecordType>(resource, { ids });
  return new Map(data.map((record) => [record.id, record]));
};

const readInterestedReplies = async (
  dataProvider: DataProvider,
): Promise<InterestedReply[]> => {
  const since = subDays(new Date(), SHOWN_DAYS).toISOString();
  const events = await readNewestEvents(dataProvider, since);
  const [contacts, companies] = await Promise.all([
    readById<Contact>(
      dataProvider,
      "contacts",
      events.flatMap(({ contact_id }) => contact_id ?? []),
    ),
    readById<Company>(
      dataProvider,
      "companies",
      events.flatMap(({ contact_id, company_id }) =>
        contact_id === null ? (company_id ?? []) : [],
      ),
    ),
  ]);
  return events.flatMap((event): InterestedReply[] => {
    if (event.contact_id !== null) {
      const contact = contacts.get(event.contact_id);
      return contact ? [{ event, kind: "contact", contact }] : [];
    }
    const company = companies.get(event.company_id!);
    return company ? [{ event, kind: "company", company }] : [];
  });
};

export const INTERESTED_REPLIES_KEY = [
  "crm_activity_events",
  "interested-replies",
] as const;

export const InterestedReplies = () => {
  const translate = useTranslate();
  const dataProvider = useDataProvider();
  const containerRef = useRef<HTMLDivElement>(null);
  const hasBackend = isSupabaseBackend();
  const {
    data: replies,
    isError,
    refetch,
  } = useQuery({
    queryKey: INTERESTED_REPLIES_KEY,
    queryFn: () => readInterestedReplies(dataProvider),
    enabled: hasBackend,
    meta: { persist: false },
  });

  if (!hasBackend || (!isError && replies?.length === 0)) return null;

  const retryKeepingFocus = () => {
    containerRef.current?.focus();
    void refetch();
  };

  return (
    <div
      ref={containerRef}
      tabIndex={-1}
      className="flex flex-col gap-4 outline-none"
    >
      {isError && (
        <AlertBanner
          tone="error"
          action={
            <Button
              type="button"
              variant="secondary"
              onClick={retryKeepingFocus}
            >
              <RefreshCw aria-hidden />
              {translate("crm.common.retry")}
            </Button>
          }
        >
          {translate("crm.today.interested_replies.load_error")}
        </AlertBanner>
      )}
      {!isError && !replies && (
        <ListSkeleton
          rows={SHOWN_REPLIES}
          aria-label={translate("crm.today.interested_replies.loading")}
        />
      )}
      {replies && replies.length > 0 && (
        <SectionCard
          data-region="interested-replies"
          title={translate("crm.today.interested_replies.title")}
        >
          {replies.map((reply) => (
            <ReplyRow key={reply.event.id} reply={reply} />
          ))}
        </SectionCard>
      )}
    </div>
  );
};

const ReplyRow = ({ reply }: { reply: InterestedReply }) => {
  const translate = useTranslate();
  const getContactLabel = useContactLabel();
  const dateLabel = useDateLabel();
  const { interest, occurred_at, summary } = reply.event;
  const isContact = reply.kind === "contact";
  return (
    <Link
      to={
        isContact
          ? `/contacts/${reply.contact.id}/show`
          : `/companies/${reply.company.id}/show`
      }
      className="flex gap-3 border-b py-[13px] no-underline last:border-b-0 hover:bg-panel"
    >
      <span aria-hidden className="inline-flex size-9 shrink-0">
        {isContact ? (
          <Avatar
            record={reply.contact}
            width={AVATAR_SIZE}
            height={AVATAR_SIZE}
          />
        ) : (
          <CompanyAvatar record={reply.company} width={AVATAR_SIZE} />
        )}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-[3px]">
        <span className="flex justify-between gap-2">
          <span className="min-w-0 text-[15px] font-medium wrap-anywhere">
            {isContact ? getContactLabel(reply.contact) : reply.company.name}
          </span>
          <span className="text-[13px] whitespace-nowrap text-muted-foreground">
            {dateLabel(occurred_at)}
          </span>
        </span>
        <span className="text-[14px] wrap-anywhere text-foreground-soft">
          {summary}
        </span>
        <span className="pt-[3px]">
          {interest === "meeting_accepted" ? (
            <StatusChip
              meaning="meeting-accepted"
              label={translate("crm.today.interested_replies.meeting_accepted")}
            />
          ) : (
            <StatusChip
              meaning="interested"
              label={translate("crm.today.interested_replies.interested")}
            />
          )}
        </span>
      </span>
    </Link>
  );
};
