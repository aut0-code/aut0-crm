import { MessageSquare, PhoneCall, StickyNote } from "lucide-react";
import { useGetIdentity, useTranslate } from "ra-core";
import { useState } from "react";

import { LogActivityForm } from "../activity/LogActivityForm";
import { UnderlineTabs } from "../misc/redesign/UnderlineTabs";
import type { Contact } from "../types";
import { ContactNoteComposer } from "./ContactNoteComposer";
import { useContactLabel } from "./useContactLabel";

const TABS = [
  { value: "note", Icon: StickyNote },
  { value: "call", Icon: PhoneCall },
  { value: "text", Icon: MessageSquare },
] as const;

type ComposerTab = (typeof TABS)[number]["value"];

export const ContactActivityComposer = ({ record }: { record: Contact }) => {
  const translate = useTranslate();
  const { identity } = useGetIdentity();
  const getContactLabel = useContactLabel();
  const [tab, setTab] = useState<ComposerTab>("note");
  if (!identity) return null;

  return (
    <div
      data-region="note-composer"
      className="rounded-xl border bg-card text-card-foreground"
    >
      <UnderlineTabs
        className="px-4"
        tabs={TABS.map(({ value, Icon }) => ({
          value,
          label: (
            <span className="flex items-center gap-[7px]">
              <Icon aria-hidden size={16} strokeWidth={1.75} />
              {translate(`crm.activity.composer.tabs.${value}`)}
            </span>
          ),
        }))}
        value={tab}
        onChange={setTab}
      />
      {/* All stay mounted, so that a switch keeps what is typed. */}
      <div className="p-4">
        <div hidden={tab !== "note"}>
          <ContactNoteComposer record={record} />
        </div>
        {(["call", "text"] as const).map((channel) => (
          <div key={channel} hidden={tab !== channel}>
            <LogActivityForm
              channel={channel}
              contactId={record.id}
              contactName={getContactLabel(record)}
            />
          </div>
        ))}
      </div>
    </div>
  );
};
