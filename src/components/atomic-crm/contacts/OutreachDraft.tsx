import { Bot, Pencil, PenLine } from "lucide-react";
import { useRecordContext, useTranslate } from "ra-core";
import { useId, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";

import { LoadError } from "../companies/AccountLinks";
import { isSupabaseBackend } from "../companies/useAccountLinks";
import { AsideSection } from "../misc/AsideSection";
import { SectionCard } from "../misc/redesign/SectionCard";
import { StatusChip } from "../misc/redesign/StatusChip";
import type {
  DraftRecipient,
  OutreachDraft as Draft,
} from "../providers/supabase/compose-draft";
import type { Contact } from "../types";
import { OutreachDraftEditor } from "./OutreachDraftEditor";
import {
  OutreachDraftPreview,
  type OutreachStatus,
} from "./OutreachDraftPreview";
import {
  OutreachDraftContext,
  useOutreachDraftContext,
  type EditedDraft,
} from "./outreachDraftContext";
import { useContactOutreach } from "./useContactOutreach";
import { useOutreachDrafts, type DraftContent } from "./useOutreachDrafts";

const STATE_VARIANTS = {
  pending: "outline",
  approved: "default",
  rejected: "destructive",
} as const;

export const OutreachDraft = () => {
  const record = useRecordContext<Contact>();
  return record && isSupabaseBackend() ? (
    <OutreachDraftSection contact={record} />
  ) : null;
};

export const OutreachDraftsCard = () => {
  const record = useRecordContext<Contact>();
  return record && isSupabaseBackend() ? (
    <OutreachDraftsCardContent contact={record} />
  ) : null;
};

const useTranslateDraft = () => {
  const translate = useTranslate();
  return (key: string, options?: Record<string, unknown>) =>
    translate(`resources.contacts.outreach.drafts.${key}`, options);
};

const toContent = (
  { channel }: Draft,
  { contact_id: _contact, deal_id: _deal, ...recipient }: DraftRecipient,
): DraftContent => ({ channel, ...recipient });

const getContactContent = (contact: Contact, draft: Draft) => {
  const recipient = draft.recipients.find(
    ({ contact_id }) => String(contact_id) === String(contact.id),
  );
  return recipient && toContent(draft, recipient);
};

export const OutreachDraftProvider = ({
  contact,
  children,
}: {
  contact: Contact;
  children: ReactNode;
}) => {
  const status = useContactOutreach(contact);
  const draftsRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  // Base UI would return focus to the editor's title, which takes focus before Base UI looks for the opener.
  const openerRef = useRef<HTMLElement | null>(null);
  const hasSaved = useRef(false);
  const [isOpen, setIsOpen] = useState(false);
  const [edited, setEdited] = useState<EditedDraft | null>(null);
  const [editorKey, setEditorKey] = useState(0);

  const openEditor = (next: EditedDraft | null) => {
    openerRef.current = document.activeElement as HTMLElement | null;
    hasSaved.current = false;
    setEdited(next);
    setEditorKey((key) => key + 1);
    setIsOpen(true);
  };

  return (
    <OutreachDraftContext.Provider value={{ status, openEditor, draftsRef }}>
      {children}
      <Dialog open={isOpen} onOpenChange={setIsOpen} disablePointerDismissal>
        <DialogContent
          ref={dialogRef}
          className="max-h-[min(var(--steady-height,100dvh),100dvh-2rem)] transition-none scroll-pb-20 overflow-y-auto shadow-lg sm:max-w-lg"
          finalFocus={() =>
            (hasSaved.current && draftsRef.current) || openerRef.current
          }
        >
          <OutreachDraftEditor
            key={editorKey}
            dialogRef={dialogRef}
            contact={contact}
            status={status}
            draft={edited?.draft ?? null}
            saved={edited?.saved ?? null}
            onSaved={() => {
              hasSaved.current = true;
              setIsOpen(false);
            }}
          />
        </DialogContent>
      </Dialog>
    </OutreachDraftContext.Provider>
  );
};

const DraftListStatus = ({
  isError,
  isPending,
  refetch,
}: Pick<
  ReturnType<typeof useOutreachDrafts>,
  "isError" | "isPending" | "refetch"
>) => {
  const translate = useTranslateDraft();
  const { status, draftsRef } = useOutreachDraftContext();
  return (
    <>
      {status.outreach?.actor === "agent" && (
        <p className="flex gap-2 text-muted-foreground">
          <Bot aria-hidden className="mt-0.5 size-4 shrink-0" />
          {translate("agent_session")}
        </p>
      )}
      {isError && (
        <LoadError
          message={translate("load_error")}
          onRetry={() => {
            // Retry disappears once used, which would lose the keyboard focus.
            draftsRef.current?.focus();
            refetch();
          }}
        />
      )}
      {isPending && (
        <div role="status" aria-label={translate("loading")}>
          <Skeleton className="h-20" />
        </div>
      )}
    </>
  );
};

const OutreachDraftsCardContent = ({ contact }: { contact: Contact }) => {
  const translate = useTranslateDraft();
  const { status, openEditor, draftsRef } = useOutreachDraftContext();
  const { data, ...query } = useOutreachDrafts(contact.id);
  const hasNoChannel = status.outreach?.channels.length === 0;

  return (
    <SectionCard
      data-region="outreach-drafts"
      title={translate("title")}
      action={
        data &&
        !hasNoChannel && (
          <button
            type="button"
            className="cursor-pointer hover:underline disabled:pointer-events-none disabled:opacity-50"
            disabled={!status.outreach}
            onClick={() => openEditor(null)}
          >
            {translate("compose")}
          </button>
        )
      }
    >
      <div ref={draftsRef} tabIndex={-1} className="outline-none">
        <DraftListStatus {...query} />
        {data?.map((draft) => (
          <DraftRow key={draft.id} contact={contact} draft={draft} />
        ))}
        {data && (hasNoChannel || data.length === 0) && (
          <p className="pt-3 text-muted-foreground">
            {translate(hasNoChannel ? "no_address" : "empty")}
          </p>
        )}
      </div>
    </SectionCard>
  );
};

const DraftRow = ({ contact, draft }: { contact: Contact; draft: Draft }) => {
  const translate = useTranslate();
  const translateDraft = useTranslateDraft();
  const { status, openEditor } = useOutreachDraftContext();
  const [isExpanded, setIsExpanded] = useState(false);
  const id = useId();
  const content = getContactContent(contact, draft);
  if (!content) return null;

  const { state } = draft.approval;
  const version = draft.current_revision_number;
  return (
    <article
      aria-label={translateDraft("version", { version })}
      className="border-b last:border-b-0"
    >
      <button
        type="button"
        aria-expanded={isExpanded}
        aria-labelledby={`${id}-subject ${id}-version`}
        aria-describedby={`${id}-state`}
        className="group flex w-full cursor-pointer flex-col gap-1.5 pt-3 pb-0.5 text-left"
        onClick={() => setIsExpanded(!isExpanded)}
      >
        <span
          id={`${id}-subject`}
          className="text-[15px] font-medium whitespace-pre-wrap wrap-anywhere group-hover:underline"
        >
          {content.subject || translate("crm.approvals.text")}
        </span>
        <span className="flex items-center gap-2">
          <span id={`${id}-state`} className="inline-flex">
            <StatusChip
              meaning={state}
              label={translateDraft(`state.${state}`)}
            />
          </span>
          <span
            id={`${id}-version`}
            className="text-[13.5px] text-muted-foreground"
          >
            {translateDraft("version_label", { version })}
          </span>
        </span>
      </button>
      {isExpanded && (
        <div className="flex flex-col gap-3 py-3">
          <OtherRecipients draft={draft} />
          <OutreachDraftPreview
            content={content}
            approval={draft.approval}
            status={status}
          />
          <div className="flex flex-wrap items-center gap-3">
            <EditDraftButton
              version={version}
              onClick={() => openEditor({ draft, saved: content })}
            />
            <Link
              to={`/approvals/${draft.id}`}
              className="text-[14px] font-medium text-link no-underline hover:underline"
            >
              {translateDraft("open_in_approvals")}
            </Link>
          </div>
        </div>
      )}
    </article>
  );
};

const OutreachDraftSection = ({ contact }: { contact: Contact }) => {
  const translate = useTranslateDraft();
  const { status, openEditor, draftsRef } = useOutreachDraftContext();
  const { data, ...query } = useOutreachDrafts(contact.id);

  return (
    <AsideSection title={translate("title")}>
      <div
        ref={draftsRef}
        tabIndex={-1}
        className="flex flex-col gap-3 outline-none"
      >
        <DraftListStatus {...query} />
        {data?.length === 0 && (
          <p className="text-muted-foreground">{translate("empty")}</p>
        )}
        {data?.map((draft) => (
          <DraftCard
            key={draft.id}
            contact={contact}
            draft={draft}
            status={status}
            onEdit={openEditor}
          />
        ))}
        {data && (
          <ComposeAction status={status} onCompose={() => openEditor(null)} />
        )}
      </div>
    </AsideSection>
  );
};

const ComposeAction = ({
  status: { outreach },
  onCompose,
}: {
  status: OutreachStatus;
  onCompose: () => void;
}) => {
  const translate = useTranslateDraft();
  if (outreach?.channels.length === 0) {
    return <p className="text-muted-foreground">{translate("no_address")}</p>;
  }
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="self-start"
      disabled={!outreach}
      onClick={onCompose}
    >
      <PenLine />
      {translate("compose")}
    </Button>
  );
};

const DraftCard = ({
  contact,
  draft,
  status,
  onEdit,
}: {
  contact: Contact;
  draft: Draft;
  status: OutreachStatus;
  onEdit: (edited: EditedDraft) => void;
}) => {
  const translate = useTranslateDraft();
  const content = getContactContent(contact, draft);
  if (!content) return null;

  const { state } = draft.approval;
  const version = draft.current_revision_number;
  return (
    <article
      aria-label={translate("version", { version })}
      className="flex flex-col gap-3 rounded-md border bg-card p-3 text-card-foreground"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="secondary">{translate("version", { version })}</Badge>
        <Badge variant={STATE_VARIANTS[state]}>
          {translate(`state.${state}`)}
        </Badge>
        <EditDraftButton
          version={version}
          className="ml-auto"
          onClick={() => onEdit({ draft, saved: content })}
        />
      </div>
      <OtherRecipients draft={draft} />
      <OutreachDraftPreview
        content={content}
        approval={draft.approval}
        status={status}
      />
    </article>
  );
};

const EditDraftButton = ({
  version,
  className,
  onClick,
}: {
  version: number;
  className?: string;
  onClick: () => void;
}) => {
  const translate = useTranslateDraft();
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className={className}
      aria-label={translate("edit_version", { version })}
      onClick={onClick}
    >
      <Pencil />
      {translate("edit")}
    </Button>
  );
};

const OtherRecipients = ({ draft }: { draft: Draft }) => {
  const translate = useTranslateDraft();
  const count = draft.recipients.length - 1;
  if (count === 0) return null;
  return (
    <p className="text-muted-foreground">
      {translate("other_recipients", { smart_count: count })}
    </p>
  );
};
