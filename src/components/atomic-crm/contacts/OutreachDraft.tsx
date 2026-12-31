import { Bot, Pencil, PenLine } from "lucide-react";
import { useRecordContext, useTranslate } from "ra-core";
import { useRef, useState, type ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";

import { LoadError } from "../companies/AccountLinks";
import { isSupabaseBackend } from "../companies/useAccountLinks";
import { AsideSection } from "../misc/AsideSection";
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

const useTranslateDraft = () => {
  const translate = useTranslate();
  return (key: string, options?: Record<string, unknown>) =>
    translate(`resources.contacts.outreach.drafts.${key}`, options);
};

const toContent = (
  { channel }: Draft,
  { contact_id: _contact, deal_id: _deal, ...recipient }: DraftRecipient,
): DraftContent => ({ channel, ...recipient });

export const OutreachDraftProvider = ({
  contact,
  children,
}: {
  contact: Contact;
  children: ReactNode;
}) => {
  const status = useContactOutreach(contact);
  const draftsRef = useRef<HTMLDivElement>(null);
  const hasSaved = useRef(false);
  const [isOpen, setIsOpen] = useState(false);
  const [edited, setEdited] = useState<EditedDraft | null>(null);
  const [editorKey, setEditorKey] = useState(0);

  const openEditor = (next: EditedDraft | null) => {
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
          className="max-h-[calc(100dvh-2rem)] overflow-y-auto shadow-lg sm:max-w-lg"
          finalFocus={() => (hasSaved.current ? draftsRef.current : true)}
        >
          <OutreachDraftEditor
            key={editorKey}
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

const OutreachDraftSection = ({ contact }: { contact: Contact }) => {
  const translate = useTranslateDraft();
  const { status, openEditor, draftsRef } = useOutreachDraftContext();
  const { data, isError, isPending, refetch } = useOutreachDrafts(contact.id);

  return (
    <AsideSection title={translate("title")}>
      <div
        ref={draftsRef}
        tabIndex={-1}
        className="flex flex-col gap-3 outline-none"
      >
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
  const recipient = draft.recipients.find(
    ({ contact_id }) => String(contact_id) === String(contact.id),
  );
  if (!recipient) return null;

  const { state } = draft.approval;
  const version = draft.current_revision_number;
  const otherCount = draft.recipients.length - 1;
  const content = toContent(draft, recipient);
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
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="ml-auto"
          aria-label={translate("edit_version", { version })}
          onClick={() => onEdit({ draft, saved: content })}
        >
          <Pencil />
          {translate("edit")}
        </Button>
      </div>
      {otherCount > 0 && (
        <p className="text-muted-foreground">
          {translate("other_recipients", { smart_count: otherCount })}
        </p>
      )}
      <OutreachDraftPreview
        content={content}
        approval={draft.approval}
        status={status}
      />
    </article>
  );
};
