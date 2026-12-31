import { useTranslate } from "ra-core";

import { useRecentContactRecords } from "../contacts/useRecentContacts";
import {
  SideContactLink,
  SideContactPlaceholders,
  SideSection,
} from "../layout/side-section";

export const RecentlyOpened = () => {
  const translate = useTranslate();
  const { ids, contacts, isPending, isError } = useRecentContactRecords();

  if (isError || (!isPending && !contacts.length)) return null;

  return (
    <SideSection
      title={translate("crm.today.recently_opened")}
      label={translate("crm.today.tools_label")}
    >
      {isPending ? (
        <SideContactPlaceholders
          ids={ids}
          label={translate("crm.today.recently_opened_loading")}
        />
      ) : (
        <div className="flex flex-col gap-[2px]">
          {contacts.map((contact) => (
            <SideContactLink key={contact.id} contact={contact} />
          ))}
        </div>
      )}
    </SideSection>
  );
};
