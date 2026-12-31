import { useRecordContext, useTranslate } from "ra-core";
import { ReferenceManyField } from "@/components/admin/reference-many-field";

import { AddTask } from "../tasks/AddTask";
import { TasksIterator } from "../tasks/TasksIterator";
import { TagsListEdit } from "./TagsListEdit";
import { ContactReach, GenderRow, NewsletterNote } from "./ContactPersonalInfo";
import { ContactBackgroundInfo } from "./ContactBackgroundInfo";
import { AsideSection } from "../misc/AsideSection";
import type { Contact } from "../types";
import { OutreachDraftsCard } from "./OutreachDraft";

export const ContactAside = () => {
  const record = useRecordContext<Contact>();
  const translate = useTranslate();

  if (!record) return null;

  return (
    <div className="flex min-w-0 flex-[2_1_330px] flex-col gap-6">
      <ContactReach />
      <OutreachDraftsCard />
      <div>
        <AsideSection
          title={translate(
            "resources.contacts.field_categories.background_info",
          )}
        >
          <ContactBackgroundInfo />
          <NewsletterNote record={record} />
          <GenderRow record={record} />
        </AsideSection>

        <AsideSection
          title={translate("resources.tags.name", { smart_count: 2 })}
        >
          <TagsListEdit />
        </AsideSection>

        <AsideSection
          title={translate("resources.tasks.name", { smart_count: 2 })}
        >
          <ReferenceManyField
            target="contact_id"
            reference="tasks"
            sort={{ field: "due_date", order: "ASC" }}
            perPage={1000}
          >
            <TasksIterator />
          </ReferenceManyField>
          <AddTask />
        </AsideSection>
      </div>
    </div>
  );
};
