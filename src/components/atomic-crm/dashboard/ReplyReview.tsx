import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useGetIdentity, useTranslate } from "ra-core";
import { useId, useRef, useState, type ReactNode, type Ref } from "react";
import { Link } from "react-router";

import { Button, buttonVariants } from "@/components/ui/button";
import { useIsMobile } from "@/hooks/use-mobile";

import {
  isSupabaseBackend,
  useRejectExpiredSession,
} from "../companies/useAccountLinks";
import { MobileBackButton } from "../misc/MobileBackButton";
import { useDateLabel } from "../misc/redesign";
import { PageTitle } from "../misc/redesign/PageTitle";
import { SectionCard } from "../misc/redesign/SectionCard";
import { StatusChip } from "../misc/redesign/StatusChip";
import {
  fetchReplyReview,
  fetchReplyReviewCount,
  REPLY_REVIEW_COUNT_QUERY_KEY,
  REPLY_REVIEW_QUERY_KEY,
  REPLY_SECTION_LIMIT,
  type Reply,
  type InboundReply,
  type ReplySubject,
} from "../providers/supabase/reply-review";
import { ApprovalLoadStatus, ApprovalPage } from "./ApprovalQueue";
import { ReplyMatchForm } from "./ReplyMatchForm";
import { useTranslateReplies } from "./useTranslateReplies";

export const ReplyReviewEntry = () => {
  const translate = useTranslateReplies();
  const rejectExpiredSession = useRejectExpiredSession();
  const { data: count, isError } = useQuery({
    queryKey: REPLY_REVIEW_COUNT_QUERY_KEY,
    queryFn: () => fetchReplyReviewCount().catch(rejectExpiredSession),
    enabled: isSupabaseBackend(),
    retry: false,
    meta: { persist: false },
  });
  if (!count || isError) return null;
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border bg-card px-5 py-4 text-[15px] leading-[1.45] text-card-foreground">
      <span className="flex-1 font-semibold">
        {translate("to_review", { smart_count: count })}
      </span>
      <Link
        to={ReplyReview.path}
        className={buttonVariants({ variant: "secondary" })}
      >
        {translate("review")}
      </Link>
    </div>
  );
};

export const ReplyReview = () => {
  const translate = useTranslateReplies();
  const isMobile = useIsMobile();
  const title = translate("title");
  return isMobile ? (
    <ApprovalPage title={title} back={<MobileBackButton to="/" />}>
      <ReplySections />
    </ApprovalPage>
  ) : (
    <div className="flex flex-col gap-6">
      <PageTitle title={title} subtitle={translate("subtitle")} />
      <ReplySections />
    </div>
  );
};

ReplyReview.path = "/replies";

const ReplySections = () => {
  const translate = useTranslateReplies();
  const queryClient = useQueryClient();
  const rejectExpiredSession = useRejectExpiredSession();
  const matchedRef = useRef<HTMLDivElement>(null);
  const { identity, isPending: isIdentityPending } = useGetIdentity();
  const { data, error, refetch } = useQuery({
    queryKey: REPLY_REVIEW_QUERY_KEY,
    queryFn: () => fetchReplyReview().catch(rejectExpiredSession),
    enabled: isSupabaseBackend(),
    retry: false,
    meta: { persist: false },
  });

  const isAgent =
    identity?.actorType === "agent" || identity?.crmRole === "agent";
  const canMatch = !isIdentityPending && !isAgent;

  const reloadAndFocusMatched = async () => {
    await queryClient.invalidateQueries({ queryKey: REPLY_REVIEW_QUERY_KEY });
    matchedRef.current?.focus();
  };

  return (
    <>
      {(error || !data) && (
        <ApprovalLoadStatus
          error={error}
          message={translate("load_error")}
          onRetry={refetch}
        />
      )}
      {data && (
        <>
          <ReplySection
            title={translate("needs_match")}
            empty={translate("needs_match_empty")}
            note={isAgent && translate("agent_note")}
            items={data.held}
            renderItem={(reply) => (
              <HeldReplyRow
                reply={reply}
                canMatch={canMatch}
                onReload={reloadAndFocusMatched}
              />
            )}
          />
          <ReplySection
            ref={matchedRef}
            title={translate("matched")}
            empty={translate("matched_empty")}
            items={data.matched}
            renderItem={(reply) => (
              <ReplyText reply={reply} subject={reply.subject}>
                {reply.hasEvent && <ActivityStatus />}
              </ReplyText>
            )}
          />
          <ReplySection
            title={translate("known")}
            empty={translate("known_empty")}
            items={data.replies}
            renderItem={(reply) => (
              <ReplyText reply={reply} subject={reply.subject}>
                {reply.interest ? (
                  <InterestChip interest={reply.interest} />
                ) : (
                  <ActivityStatus />
                )}
              </ReplyText>
            )}
          />
        </>
      )}
    </>
  );
};

const ReplySection = <Item extends Reply>({
  ref,
  title,
  empty,
  note,
  items,
  renderItem,
}: {
  ref?: Ref<HTMLDivElement>;
  title: string;
  empty: string;
  note?: ReactNode;
  items: Item[];
  renderItem: (item: Item) => ReactNode;
}) => {
  const translate = useTranslateReplies();
  return (
    <SectionCard
      ref={ref}
      role="region"
      aria-label={title}
      tabIndex={-1}
      title={title}
    >
      {note && <p className="py-2 text-foreground-soft">{note}</p>}
      {items.length === 0 ? (
        <p className="py-2 text-muted-foreground">{empty}</p>
      ) : (
        <ul>
          {items.map((item) => (
            <li
              key={item.id}
              className="flex flex-col gap-3 border-b py-[13px] last:border-b-0"
            >
              {renderItem(item)}
            </li>
          ))}
        </ul>
      )}
      {items.length === REPLY_SECTION_LIMIT && (
        <p className="pt-2 text-[13px] text-muted-foreground">
          {translate("limit", { limit: REPLY_SECTION_LIMIT })}
        </p>
      )}
    </SectionCard>
  );
};

const ReplyText = ({
  reply: { occurredAt, summary, sourceUrl },
  subject,
  summaryId,
  children,
}: {
  reply: Reply;
  subject?: ReplySubject;
  summaryId?: string;
  children?: ReactNode;
}) => {
  const translate = useTranslateReplies();
  const dateLabel = useDateLabel();
  return (
    <div className="flex min-w-0 flex-col gap-1 wrap-anywhere">
      <div className="flex flex-wrap justify-between gap-x-3">
        {subject && <SubjectName subject={subject} />}
        <span className="text-[13px] text-muted-foreground">
          {dateLabel(occurredAt)}
        </span>
      </div>
      <p id={summaryId}>{summary}</p>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted-foreground">
        {children}
        {sourceUrl && (
          <a
            href={sourceUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium text-link hover:underline"
          >
            {translate("open_email")}
          </a>
        )}
      </div>
    </div>
  );
};

const SubjectName = ({
  subject: { kind, id, name },
}: {
  subject: ReplySubject;
}) => {
  const translate = useTranslate();
  const label =
    name ||
    translate(
      kind === "company" ? "crm.today.replies.company" : "crm.contacts.unnamed",
      { id },
    );
  if (name === null) return <span className="font-medium">{label}</span>;
  return (
    <Link
      to={`/${kind === "company" ? "companies" : "contacts"}/${id}/show`}
      className="font-medium text-link hover:underline"
    >
      {label}
    </Link>
  );
};

const ActivityStatus = () => <span>{useTranslateReplies()("logged")}</span>;

const InterestChip = ({
  interest,
}: {
  interest: NonNullable<InboundReply["interest"]>;
}) => {
  const translate = useTranslate();
  return interest === "meeting_accepted" ? (
    <StatusChip
      meaning="meeting-accepted"
      label={translate("crm.today.interested_replies.meeting_accepted")}
    />
  ) : (
    <StatusChip
      meaning="interested"
      label={translate("crm.today.interested_replies.interested")}
    />
  );
};

const HeldReplyRow = ({
  reply,
  canMatch,
  onReload,
}: {
  reply: Reply;
  canMatch: boolean;
  onReload: () => Promise<void>;
}) => {
  const translate = useTranslateReplies();
  const summaryId = useId();
  const toggleRef = useRef<HTMLButtonElement>(null);
  const [isOpen, setIsOpen] = useState(false);

  const cancel = () => {
    toggleRef.current?.focus();
    setIsOpen(false);
  };

  return (
    <>
      <ReplyText reply={reply} summaryId={summaryId} />
      {canMatch && (
        <Button
          ref={toggleRef}
          type="button"
          variant="secondary"
          className="self-start"
          aria-expanded={isOpen}
          aria-describedby={summaryId}
          onClick={() => setIsOpen(!isOpen)}
        >
          {translate("match")}
        </Button>
      )}
      {canMatch && isOpen && (
        <ReplyMatchForm
          itemId={reply.id}
          onReload={onReload}
          onCancel={cancel}
        />
      )}
    </>
  );
};
