import { MoreHorizontal, Pencil, Plus, StickyNote, Trash2 } from "lucide-react";
import { InfiniteListBase, useListContext, useTranslate } from "ra-core";
import { useRef, useState, type RefObject } from "react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

import { InfinitePagination } from "../misc/InfinitePagination";
import { Markdown } from "../misc/Markdown";
import {
  AlertBanner,
  EmptyState,
  ListSkeleton,
  useDateLabel,
} from "../misc/redesign";
import { TimelineItem } from "../misc/redesign/TimelineItem";
import { NoteAttachments } from "../notes/NoteAttachments";
import { NoteCreate } from "../notes/NoteCreate";
import { NoteEditForm } from "../notes/NoteEditForm";
import { useDeleteNote } from "../notes/useDeleteNote";
import { useGetSalesName } from "../sales/useGetSalesName";
import type { Deal, DealNote } from "../types";
import { DealSection } from "./DealSection";

export const DealNotes = ({ deal }: { deal: Deal }) => {
  const translate = useTranslate();
  const [isComposing, setIsComposing] = useState(false);
  const composeRef = useRef<HTMLButtonElement>(null);

  return (
    <InfiniteListBase
      resource="deal_notes"
      filter={{ deal_id: deal.id }}
      sort={{ field: "date", order: "DESC" }}
      perPage={25}
      disableSyncWithLocation
      storeKey={false}
    >
      <DealSection
        region="notes"
        title={translate("resources.notes.name", { smart_count: 2 })}
        action={
          <Button
            ref={composeRef}
            variant="outline"
            className="h-8"
            onClick={() => setIsComposing(!isComposing)}
          >
            {isComposing ? (
              translate("ra.action.cancel")
            ) : (
              <>
                <Plus />
                {translate("resources.notes.action.add")}
              </>
            )}
          </Button>
        }
      >
        {isComposing && (
          <NoteCreate
            reference="deals"
            autoFocus
            className="mt-3.5"
            onCreated={() => {
              setIsComposing(false);
              composeRef.current?.focus();
            }}
          />
        )}
        <NoteList composeRef={composeRef} />
      </DealSection>
    </InfiniteListBase>
  );
};

type ComposeRef = RefObject<HTMLButtonElement | null>;

const NoteList = ({ composeRef }: { composeRef: ComposeRef }) => {
  const translate = useTranslate();
  const { data, error, isPending, hasNextPage, refetch } =
    useListContext<DealNote>();

  if (isPending) {
    return (
      <ListSkeleton
        rows={1}
        aria-label={translate("crm.common.loading")}
        className="mt-3.5"
      />
    );
  }
  return (
    <>
      {error && (
        <AlertBanner
          tone="error"
          className="mt-3.5"
          action={
            <Button variant="outline" onClick={() => refetch()}>
              {translate("crm.common.retry")}
            </Button>
          }
        >
          {translate("resources.notes.list.error_loading")}
        </AlertBanner>
      )}
      {!error && !data?.length && (
        <EmptyState
          icon={StickyNote}
          title={translate("resources.notes.empty")}
          description={translate("crm.deals.sheet.notes.empty_description")}
          className="mt-3.5"
        />
      )}
      {!!data?.length && (
        <ol className="mt-3.5">
          {data.map((note) => (
            <NoteItem key={note.id} note={note} composeRef={composeRef} />
          ))}
        </ol>
      )}
      {hasNextPage && <InfinitePagination />}
    </>
  );
};

const NoteItem = ({
  note,
  composeRef,
}: {
  note: DealNote;
  composeRef: ComposeRef;
}) => {
  const formatDate = useDateLabel();
  const [isEditing, setIsEditing] = useState(false);

  return (
    <TimelineItem
      icon={StickyNote}
      tone="grey"
      title={<NoteTitle salesId={note.sales_id} />}
      time={note.date ? formatDate(note.date) : ""}
      hoverActions={
        <NoteActionsMenu
          note={note}
          onEdit={() => setIsEditing(true)}
          composeRef={composeRef}
        />
      }
      body={
        isEditing ? (
          <NoteEditForm note={note} onClose={() => setIsEditing(false)} />
        ) : (
          <>
            {note.text && (
              <Markdown className="wrap-anywhere [&_p]:leading-[1.45]">
                {note.text}
              </Markdown>
            )}
            <NoteAttachments note={note} />
          </>
        )
      }
    />
  );
};

const NAME_SLOT = "{name}";

const NoteTitle = ({ salesId }: { salesId: DealNote["sales_id"] }) => {
  const translate = useTranslate();
  const name = useGetSalesName(salesId);
  const [before, after] = translate("resources.notes.author_added", {
    name: NAME_SLOT,
  }).split(NAME_SLOT);
  return (
    <>
      {before}
      <b>{name}</b>
      {after}
    </>
  );
};

const NoteActionsMenu = ({
  note,
  onEdit,
  composeRef,
}: {
  note: DealNote;
  onEdit: () => void;
  composeRef: ComposeRef;
}) => {
  const translate = useTranslate();
  const deleteNote = useDeleteNote(note);
  const isDeleted = useRef(false);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={translate("crm.deals.sheet.notes.more_actions")}
          />
        }
      >
        <MoreHorizontal />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        finalFocus={() => (isDeleted.current ? composeRef.current : true)}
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
