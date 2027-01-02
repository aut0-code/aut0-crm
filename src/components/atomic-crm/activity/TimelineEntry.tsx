import {
  Bot,
  Building2,
  CalendarDays,
  Handshake,
  Mail,
  MessageSquare,
  MoreHorizontal,
  Pencil,
  PhoneCall,
  Reply,
  StickyNote,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import {
  ResourceContextProvider,
  useGetManyAggregate,
  useTranslate,
  type Identifier,
  type RaRecord,
} from "ra-core";
import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState, type ReactNode, type RefObject } from "react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

import { useContactLabel } from "../contacts/useContactLabel";
import { Markdown } from "../misc/Markdown";
import { useDateLabel } from "../misc/redesign";
import { CHIP_TONES, type ChipTone } from "../misc/redesign/chipTones";
import { StatusChip, type ChipMeaning } from "../misc/redesign/StatusChip";
import { TimelineItem } from "../misc/redesign/TimelineItem";
import { NoteAttachments } from "../notes/NoteAttachments";
import { NoteEditForm } from "../notes/NoteEditForm";
import { useDeleteNote } from "../notes/useDeleteNote";
import type { DraftDecision } from "../providers/supabase/approval-queue";
import type { Contact, ContactNote, Sale, TimelineEntryRecord } from "../types";
import {
  isCompanyEntry,
  isFromContact,
  isFromSharedInbox,
  isTextFromUnknownSender,
} from "./companyEntry";
import { CompanyEntryAction, ContactLink } from "./CompanyEntryParts";
import { TimelineOutcome } from "./TimelineOutcome";

type Look = { icon: LucideIcon; tone: ChipTone; action: string };

const RECEIVED: Partial<Record<TimelineEntryRecord["entry_kind"], Look>> = {
  email: { icon: Reply, tone: "green", action: "replied_by_email" },
  text: { icon: MessageSquare, tone: "green", action: "replied_by_text" },
  meeting: { icon: CalendarDays, tone: "green", action: "met" },
};

const LOOKS: Record<
  Exclude<TimelineEntryRecord["entry_kind"], "contact_added">,
  Look
> = {
  note: { icon: StickyNote, tone: "grey", action: "added_note" },
  email: { icon: Mail, tone: "blue", action: "sent_email" },
  call: { icon: PhoneCall, tone: "blue", action: "called" },
  text: { icon: MessageSquare, tone: "blue", action: "sent_text" },
  meeting: { icon: CalendarDays, tone: "blue", action: "met" },
  draft: { icon: Mail, tone: "violet", action: "prepared_draft" },
  deal_added: { icon: Handshake, tone: "grey", action: "added_deal" },
  deal_note: { icon: StickyNote, tone: "grey", action: "added_note" },
  company_added: { icon: Building2, tone: "grey", action: "added_company" },
};

const hasActor = ({ actor_kind, actor_sales_id }: TimelineEntryRecord) =>
  actor_kind !== null || actor_sales_id !== null;

const isActorContact = (entry: TimelineEntryRecord): boolean =>
  isCompanyEntry(entry)
    ? isFromContact(entry)
    : entry.direction === "inbound" &&
      (entry.entry_kind === "text" || !hasActor(entry));

const getLook = (entry: TimelineEntryRecord): Look | undefined => {
  const { entry_kind, direction, summary } = entry;
  if (entry_kind === "contact_added") return undefined;
  if (entry_kind === "deal_added" && !summary) {
    return { ...LOOKS.deal_added, action: "added_unnamed_deal" };
  }
  if (
    entry_kind === "call" &&
    direction === "inbound" &&
    !isActorContact(entry)
  ) {
    return { ...LOOKS.call, action: "received_call" };
  }
  if (entry_kind === "text" && direction === "inbound" && hasActor(entry)) {
    return { ...LOOKS.text, tone: "green", action: "texted" };
  }
  return (direction === "inbound" && RECEIVED[entry_kind]) || LOOKS[entry_kind];
};

type Chip = { meaning: ChipMeaning; label: string };

const INTEREST_CHIPS: Record<string, Chip> = {
  expressed: {
    meaning: "interested",
    label: "crm.today.interested_replies.interested",
  },
  meeting_accepted: {
    meaning: "meeting-accepted",
    label: "crm.today.interested_replies.meeting_accepted",
  },
};

const DECISION_CHIPS: Record<DraftDecision, Chip> = {
  pending: { meaning: "pending", label: "crm.approvals.pending_approval" },
  approved: { meaning: "approved", label: "crm.approvals.approved" },
  rejected: { meaning: "rejected", label: "crm.approvals.rejected" },
};

const getChip = (
  { interest }: TimelineEntryRecord,
  draftDecision?: DraftDecision,
): Chip | undefined =>
  interest
    ? INTEREST_CHIPS[interest]
    : draftDecision && DECISION_CHIPS[draftDecision];

const getSourceUrl = ({ source_url }: TimelineEntryRecord) =>
  source_url && /^https?:\/\//i.test(source_url) ? source_url : undefined;

type TimelineEntryProps = {
  entry: TimelineEntryRecord;
  contact?: Contact;
  draftDecision?: DraftDecision;
  regionRef: RefObject<HTMLElement | null>;
};

export const TimelineEntry = ({ regionRef, ...props }: TimelineEntryProps) =>
  props.entry.entry_kind === "note" && props.entry.note_id !== null ? (
    <ResourceContextProvider value="contact_notes">
      <NoteEntry {...props} regionRef={regionRef} />
    </ResourceContextProvider>
  ) : (
    <EntryItem {...props} />
  );

const NoteText = ({ text }: { text: string }) => (
  <Markdown className="[&_p]:leading-[1.45]">{text}</Markdown>
);

const NoteEntry = ({ entry, regionRef, ...props }: TimelineEntryProps) => {
  const [isEditing, setIsEditing] = useState(false);
  const refreshTimeline = useRefreshTimeline();
  const { data: notes } = useGetManyAggregate<ContactNote>("contact_notes", {
    ids: [entry.note_id!],
  });
  const note = notes?.[0];
  // A deleted note leaves the cache at once and comes back when the deletion is undone.
  if (notes && !note) return null;

  const text = note ? note.text : entry.summary;
  return (
    <EntryItem
      {...props}
      entry={entry}
      hoverActions={
        note && (
          <NoteActionsMenu
            note={note}
            onEdit={() => setIsEditing(true)}
            regionRef={regionRef}
          />
        )
      }
      body={
        note && isEditing ? (
          <NoteEditForm
            note={note}
            showStatus
            onSaved={refreshTimeline}
            onClose={() => setIsEditing(false)}
          />
        ) : (
          <>
            {text && <NoteText text={text} />}
            {note && <NoteAttachments note={note} />}
          </>
        )
      }
    />
  );
};

export const EmailSummary = ({
  subject,
  summary,
}: {
  subject: string;
  summary: string | null;
}) => (
  <>
    <span className="font-medium text-foreground">{subject}</span>
    {summary && `${/[.!?]$/.test(subject) ? "" : "."} ${summary}`}
  </>
);

const getBody = ({
  entry_kind,
  subject,
  summary,
}: TimelineEntryRecord): ReactNode => {
  if (entry_kind === "deal_added") return null;
  if (entry_kind === "deal_note" && summary) return <NoteText text={summary} />;
  if (entry_kind === "email" && subject) {
    return <EmailSummary subject={subject} summary={summary} />;
  }
  return summary;
};

const EntryItem = ({
  entry,
  contact,
  draftDecision,
  body = getBody(entry),
  hoverActions,
}: Omit<TimelineEntryProps, "regionRef"> & {
  body?: ReactNode;
  hoverActions?: ReactNode;
}) => {
  const translate = useTranslate();
  const formatDate = useDateLabel();
  const look = getLook(entry);
  if (!look) return null;

  const action = translate(`crm.contacts.timeline.actions.${look.action}`, {
    deal: entry.summary,
  });
  const chip = getChip(entry, draftDecision);
  const sourceUrl = getSourceUrl(entry);

  return (
    <TimelineItem
      icon={look.icon}
      tone={look.tone}
      title={
        isCompanyEntry(entry) && isTextFromUnknownSender(entry) ? (
          <b>{translate("crm.companies.timeline.incoming_text")}</b>
        ) : (
          <>
            <Actor entry={entry} contact={contact} />
            {isCompanyEntry(entry) ? (
              <CompanyEntryAction entry={entry} action={look.action} />
            ) : (
              // One text node: a separate space changes the letter spacing.
              ` ${action}`
            )}
          </>
        )
      }
      time={formatDate(entry.occurred_at)}
      hoverActions={hoverActions}
      body={body}
      chip={
        (chip || entry.outcome || sourceUrl) && (
          <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1.5">
            {chip && (
              <StatusChip
                meaning={chip.meaning}
                label={translate(chip.label)}
              />
            )}
            <TimelineOutcome outcome={entry.outcome} />
            {sourceUrl && (
              <a
                href={sourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[13px] font-medium text-link hover:underline"
              >
                {translate("crm.contacts.timeline.open_source")}
              </a>
            )}
          </span>
        )
      }
    />
  );
};

const NAME_ONLY = { columns: ["id", "first_name", "last_name"] };
const CONTACT_ONLY = { columns: ["id", "contact_id"] };

/**
 * Names who sent an inbound event. The timeline also lists the event for the contacts that
 * were copied on it, so the open record is not always the sender.
 */
const useSender = (eventId: Identifier | null, contact?: Contact) => {
  const getContactLabel = useContactLabel();
  const { data: events, isLoading: isEventLoading } = useGetManyAggregate<
    RaRecord & { contact_id: Identifier | null }
  >(
    "crm_activity_events",
    { ids: [eventId!], meta: CONTACT_ONLY },
    { enabled: eventId !== null },
  );
  const senderId = events?.[0]?.contact_id ?? null;
  const isOpenRecord = senderId === contact?.id;
  const { data: others, isLoading: isOtherLoading } =
    useGetManyAggregate<Contact>(
      "contacts",
      { ids: [senderId!], meta: NAME_ONLY },
      { enabled: senderId !== null && !isOpenRecord },
    );
  const sender = isOpenRecord ? contact : others?.[0];
  return {
    id: senderId,
    name: sender && getContactLabel(sender),
    isLoading: isEventLoading || isOtherLoading,
  };
};

const Actor = ({
  entry,
  contact,
}: Pick<TimelineEntryProps, "entry" | "contact">) => {
  const { actor_kind, actor_sales_id, event_id } = entry;
  const translate = useTranslate();
  const { data: members, isLoading: isMemberLoading } =
    useGetManyAggregate<Sale>(
      "sales",
      { ids: [actor_sales_id!], meta: NAME_ONLY },
      { enabled: actor_sales_id !== null },
    );
  const isContact = isActorContact(entry);
  const sender = useSender(isContact ? event_id : null, contact);
  const memberName = [members?.[0]?.first_name, members?.[0]?.last_name]
    .filter(Boolean)
    .join(" ");
  const inboxName =
    isCompanyEntry(entry) && isFromSharedInbox(entry)
      ? entry.inbox_address || translate("crm.companies.timeline.shared_inbox")
      : undefined;
  const name = inboxName ?? (isContact ? sender.name : memberName);
  const isLoading = isMemberLoading || sender.isLoading;

  return (
    <>
      <b>
        {!contact && sender.id !== null && sender.name ? (
          <ContactLink id={sender.id} name={sender.name} />
        ) : (
          name || (isLoading ? "" : translate("crm.contacts.timeline.someone"))
        )}
      </b>
      {actor_kind === "agent" && !isContact && (
        <span
          className={cn(
            "ml-1.5 inline-flex h-5 items-center gap-1 rounded-full border px-2 align-middle text-[12px] font-medium",
            CHIP_TONES.grey,
          )}
        >
          <Bot aria-hidden size={12} strokeWidth={2} />
          {translate("crm.layout.role.agent")}
        </span>
      )}
    </>
  );
};

const NoteActionsMenu = ({
  note,
  onEdit,
  regionRef,
}: {
  note: ContactNote;
  onEdit: () => void;
  regionRef: TimelineEntryProps["regionRef"];
}) => {
  const translate = useTranslate();
  const refreshTimeline = useRefreshTimeline();
  const deleteNote = useDeleteNote(note, { onSettled: refreshTimeline });
  const isDeleted = useRef(false);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={translate("crm.contacts.timeline.more_note_actions")}
          />
        }
      >
        <MoreHorizontal />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        finalFocus={() => (isDeleted.current ? regionRef.current : true)}
      >
        <DropdownMenuItem onClick={onEdit}>
          <Pencil />
          {translate("resources.notes.action.edit")}
        </DropdownMenuItem>
        <DropdownMenuItem
          onClick={() => {
            isDeleted.current = true;
            deleteNote();
          }}
        >
          <Trash2 />
          {translate("resources.notes.action.delete")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

const useRefreshTimeline = () => {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: ["contact_timeline"] });
    void queryClient.invalidateQueries({ queryKey: ["company_timeline"] });
  };
};
