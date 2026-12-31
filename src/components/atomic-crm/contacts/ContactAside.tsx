import { useRecordContext } from "ra-core";

import type { Contact } from "../types";
import { ContactDetailsCard } from "./ContactDetailsCard";
import { ContactReach } from "./ContactPersonalInfo";
import { ContactFollowUpsCard } from "./ContactTasksList";
import { OutreachDraftsCard } from "./OutreachDraft";

export const ContactAside = () => {
  const record = useRecordContext<Contact>();
  if (!record) return null;

  return (
    <div className="flex min-w-0 flex-[2_1_330px] flex-col gap-6">
      <ContactReach />
      <OutreachDraftsCard />
      <ContactFollowUpsCard contact={record} />
      <ContactDetailsCard contact={record} />
    </div>
  );
};
