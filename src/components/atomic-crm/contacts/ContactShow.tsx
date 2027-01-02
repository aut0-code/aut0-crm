import { ShowBase, useShowContext, useTranslate } from "ra-core";
import type { ShowBaseProps } from "ra-core";
import { useIsMobile } from "@/hooks/use-mobile";

import { RecordTimeline } from "../activity/RecordTimeline";
import { TopbarBreadcrumb } from "../layout/Topbar";
import { OutreachDraftProvider } from "./OutreachDraft";
import { useOutreachDraftContext } from "./outreachDraftContext";
import type { Contact } from "../types";
import { ContactActivityComposer } from "./ContactActivityComposer";
import { ContactAside } from "./ContactAside";
import { ContactHeader } from "./ContactHeader";
import { ContactListNavigator } from "./ContactListNavigator";
import { ContactRestrictionAlert } from "./ContactRestrictions";
import { ContactShowMobile } from "./ContactShowMobile";
import { ResearchPanel } from "./ResearchPanel";
import { useContactLabel } from "./useContactLabel";
import { useTrackRecentContact } from "./useRecentContacts";

export const ContactShow = (props: ShowBaseProps = {}) => {
  const isMobile = useIsMobile();

  return (
    <ShowBase
      queryOptions={{
        onError: isMobile
          ? () => {
              {
                /** Disable error notification as the content handles offline */
              }
            }
          : undefined,
      }}
      {...props}
    >
      {isMobile ? <ContactShowMobile /> : <ContactShowContent />}
    </ShowBase>
  );
};

const ContactShowContent = () => {
  const { record, isPending } = useShowContext<Contact>();
  useTrackRecentContact();

  return (
    <>
      <ContactListNavigator />
      {!isPending && record && (
        <OutreachDraftProvider key={record.id} contact={record}>
          <ContactRecord record={record} />
        </OutreachDraftProvider>
      )}
    </>
  );
};

const ContactRecord = ({ record }: { record: Contact }) => {
  const {
    status: { outreach },
  } = useOutreachDraftContext();
  const translate = useTranslate();
  const getContactLabel = useContactLabel();
  return (
    <div className="flex flex-col gap-6">
      <TopbarBreadcrumb
        links={[
          {
            to: "/contacts",
            label: translate("resources.contacts.name", { smart_count: 2 }),
          },
        ]}
        current={getContactLabel(record)}
      />
      <ContactRestrictionAlert
        restrictionCodes={outreach?.restrictionCodes ?? []}
      />
      <ContactHeader record={record} />
      <div className="flex flex-wrap items-start gap-6">
        <div className="flex min-w-0 flex-[3_1_520px] flex-col gap-6">
          <RecordTimeline
            subject={{ kind: "contact", record }}
            composer={<ContactActivityComposer record={record} />}
          />
        </div>
        <div className="min-w-0 flex-[2_1_330px]">
          <ContactAside />
          <ResearchPanel contact={record} className="mt-6" />
        </div>
      </div>
    </div>
  );
};
