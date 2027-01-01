import { Tabs } from "@base-ui/react/tabs";
import { ChevronLeft, RefreshCw } from "lucide-react";
import { RecordRepresentation, useShowContext, useTranslate } from "ra-core";
import { useState, type ReactNode } from "react";
import { useNavigate, useSearchParams } from "react-router";

import { ReferenceField } from "@/components/admin/reference-field";
import { TextField } from "@/components/admin/text-field";
import { Button } from "@/components/ui/button";

import { RecordTimeline } from "../activity/RecordTimeline";
import { MobileContent } from "../layout/MobileContent";
import MobileHeader from "../layout/MobileHeader";
import { AsideSection } from "../misc/AsideSection";
import { AlertBanner, ListSkeleton } from "../misc/redesign";
import { isDone } from "../tasks/tasksPredicate";
import { useTasksByDueDate } from "../tasks/useFollowUps";
import type { Contact } from "../types";
import { Avatar } from "./Avatar";
import { ContactAccountManager } from "./ContactAccountManager";
import { ContactBackgroundInfo } from "./ContactBackgroundInfo";
import { ContactEditSheet } from "./ContactEditSheet";
import {
  CallButton,
  ComposeDraftButton,
  ContactActionsMenu,
} from "./ContactHeader";
import { ContactStatusSelector } from "./ContactInputs";
import { ContactPersonalInfo } from "./ContactPersonalInfo";
import { ContactRestrictionAlert } from "./ContactRestrictions";
import { ContactReachChip, ContactStatusChip } from "./ContactTable";
import { ContactFollowUpsCard } from "./ContactTasksList";
import { OutreachDraft, OutreachDraftProvider } from "./OutreachDraft";
import { useOutreachDraftContext } from "./outreachDraftContext";
import { ResearchPanel } from "./ResearchPanel";
import { TagsListEdit } from "./TagsListEdit";
import { useTrackRecentContact } from "./useRecentContacts";

type PhoneTab = "timeline" | "tasks" | "details";

const toPhoneTab = (param: string | null): PhoneTab =>
  param === "tasks" || param === "details" ? param : "timeline";

export const ContactShowMobile = () => {
  const translate = useTranslate();
  const { record, isPending, error, refetch } = useShowContext<Contact>();
  useTrackRecentContact();

  if (record) {
    return (
      <OutreachDraftProvider key={record.id} contact={record}>
        <ContactRecordMobile record={record} />
      </OutreachDraftProvider>
    );
  }
  return (
    <ContactPage>
      {isPending && (
        <ListSkeleton aria-label={translate("crm.common.loading")} />
      )}
      {error && (
        <AlertBanner
          tone="error"
          action={
            <Button type="button" variant="secondary" onClick={() => refetch()}>
              <RefreshCw aria-hidden />
              {translate("crm.common.retry")}
            </Button>
          }
        >
          {translate("resources.contacts.show.error_loading")}
        </AlertBanner>
      )}
    </ContactPage>
  );
};

const ContactPage = ({
  actions,
  children,
}: {
  actions?: ReactNode;
  children: ReactNode;
}) => {
  const translate = useTranslate();
  const navigate = useNavigate();
  return (
    <>
      <MobileHeader hasSearch={false}>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={translate("crm.contacts.phone.back")}
          onClick={() => navigate("/contacts")}
        >
          <ChevronLeft className="size-[21px]" />
        </Button>
        <h1 className="flex-1 text-[21px] font-semibold tracking-[-0.01em]">
          {translate("resources.contacts.forcedCaseName")}
        </h1>
        {actions}
      </MobileHeader>
      <MobileContent>
        <div className="flex flex-col gap-4 text-[15px] leading-[1.45]">
          {children}
        </div>
      </MobileContent>
    </>
  );
};

const ContactRecordMobile = ({ record }: { record: Contact }) => {
  const {
    status: { prospect, outreach },
  } = useOutreachDraftContext();
  const translate = useTranslate();
  const [isEditOpen, setIsEditOpen] = useState(false);

  return (
    <ContactPage
      actions={
        <ContactActionsMenu
          record={record}
          onEdit={() => setIsEditOpen(true)}
          triggerClassName="border-0 bg-transparent aria-expanded:bg-white/10 [&_svg]:size-[21px]!"
        />
      }
    >
      <ContactEditSheet
        open={isEditOpen}
        onOpenChange={setIsEditOpen}
        contactId={record.id}
      />
      <div className="flex items-center gap-3.5">
        <Avatar width={58} />
        <div className="flex min-w-0 flex-col gap-[3px]">
          <h2 className="text-[23px] leading-[1.2] font-semibold tracking-[-0.015em]">
            <RecordRepresentation />
          </h2>
          <ContactPosition record={record} />
        </div>
      </div>
      <div className="flex flex-wrap gap-[7px]">
        <ContactReachChip contact={{ ...record, prospect }} />
        <ContactStatusChip
          status={record.status}
          fallbackLabel={
            record.status?.trim() || translate("crm.contacts.no_status")
          }
        />
      </div>
      <ContactRestrictionAlert
        restrictionCodes={outreach?.restrictionCodes ?? []}
      />
      <div className="grid grid-cols-[2fr_1fr] gap-2">
        <ComposeDraftButton className="h-[46px]" />
        <CallButton record={record} className="h-[46px] only:col-span-2" />
      </div>
      <ContactTabs record={record} />
    </ContactPage>
  );
};

const ContactPosition = ({ record }: { record: Contact }) => {
  const translate = useTranslate();
  const { title, company_id } = record;
  if (!title && company_id == null) return null;
  return (
    <span className="text-foreground-soft">
      {title && company_id != null
        ? `${translate("crm.contacts.phone.position", { title })} `
        : title}
      {company_id != null && (
        <ReferenceField source="company_id" reference="companies" link="show">
          <TextField source="name" />
        </ReferenceField>
      )}
    </span>
  );
};

const ContactTabs = ({ record }: { record: Contact }) => {
  const translate = useTranslate();
  const [searchParams, setSearchParams] = useSearchParams();
  // Saving a follow-up refreshes this list, but not the count on the cached contact.
  const { data: tasks } = useTasksByDueDate({ filterByContact: record.id });
  const openCount =
    tasks?.filter((task) => !isDone(task)).length ?? record.nb_tasks ?? 0;
  const tabs: { value: PhoneTab; label: string }[] = [
    { value: "timeline", label: translate("crm.contacts.timeline.title") },
    {
      value: "tasks",
      label: translate("crm.contacts.phone.follow_ups", {
        count: openCount,
      }),
    },
    { value: "details", label: translate("crm.common.details") },
  ];

  return (
    <Tabs.Root
      value={toPhoneTab(searchParams.get("tab"))}
      onValueChange={(tab) => setSearchParams({ tab }, { replace: true })}
      className="flex flex-col gap-5"
    >
      <Tabs.List data-region="tabs" className="flex gap-6 border-b">
        {tabs.map(({ value, label }) => (
          <Tabs.Tab
            key={value}
            value={value}
            className="-mb-px h-11 border-b-2 border-transparent text-[15px] leading-[normal] font-medium whitespace-nowrap text-foreground-soft transition-colors hover:text-foreground data-active:border-brand data-active:font-semibold data-active:text-foreground"
          >
            {label}
          </Tabs.Tab>
        ))}
      </Tabs.List>
      <Tabs.Panel value="timeline">
        <RecordTimeline
          subject={{ kind: "contact", record }}
          hasToolbar={false}
        />
      </Tabs.Panel>
      <Tabs.Panel value="tasks">
        <ContactFollowUpsCard contact={record} />
      </Tabs.Panel>
      <Tabs.Panel value="details">
        <ContactDetails record={record} />
      </Tabs.Panel>
    </Tabs.Root>
  );
};

const ContactDetails = ({ record }: { record: Contact }) => {
  const translate = useTranslate();
  return (
    <>
      <AsideSection title={translate("resources.notes.fields.status")}>
        <ContactStatusSelector />
      </AsideSection>
      <AsideSection title={translate("resources.contacts.fields.sales_id")}>
        <ContactAccountManager contact={record} />
      </AsideSection>
      <AsideSection
        title={translate("resources.contacts.field_categories.personal_info")}
      >
        <ContactPersonalInfo />
      </AsideSection>
      <ResearchPanel contact={record} className="mb-6" />
      <OutreachDraft />
      <AsideSection
        title={translate("resources.contacts.field_categories.background_info")}
      >
        <ContactBackgroundInfo />
      </AsideSection>
      <AsideSection
        title={translate("resources.tags.name", { smart_count: 2 })}
      >
        <TagsListEdit />
      </AsideSection>
    </>
  );
};
