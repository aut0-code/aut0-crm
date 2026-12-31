import { Trash2 } from "lucide-react";
import {
  EditBase,
  Form,
  useEditContext,
  useTranslate,
  type MutationMode,
} from "ra-core";
import { CancelButton } from "@/components/admin/cancel-button";
import { DeleteButton } from "@/components/admin/delete-button";
import { SaveButton } from "@/components/admin/form";

import { isSupabaseBackend } from "../companies/useAccountLinks";
import type { Contact } from "../types";
import { ContactInputs } from "./ContactInputs";
import { ContactLoadStatus } from "./ContactLoadStatus";
import { ContactMergeButton } from "./ContactMergeButton";
import { ExportVCardButton } from "./ExportVCardButton";
import { FormSaveBar } from "../layout/FormToolbar";
import { TopbarBreadcrumb } from "../layout/Topbar";
import { FormCard } from "../misc/redesign/FormSection";
import { PageTitle } from "../misc/redesign/PageTitle";
import {
  cleanupContactForEdit,
  defaultEmailJsonb,
  defaultPhoneJsonb,
} from "./contactModel";
import { useContactLabel } from "./useContactLabel";
import { useProviderEdit } from "./useProviderForm";

export const ContactEdit = ({
  mutationMode,
}: {
  mutationMode?: MutationMode;
}) => {
  const providerEdit = useProviderEdit();
  const loadStatus = isSupabaseBackend() ? <ContactLoadStatus /> : undefined;
  return (
    <EditBase
      redirect="show"
      transform={cleanupContactForEdit}
      mutationMode={mutationMode}
      loading={loadStatus}
      error={loadStatus}
      {...providerEdit}
    >
      <ContactEditContent />
    </EditBase>
  );
};

const normalizeContactArrayFields = (record: Contact) => ({
  ...record,
  email_jsonb:
    record.email_jsonb && record.email_jsonb.length > 0
      ? record.email_jsonb
      : defaultEmailJsonb,
  phone_jsonb:
    record.phone_jsonb && record.phone_jsonb.length > 0
      ? record.phone_jsonb
      : defaultPhoneJsonb,
});

const ContactEditContent = () => {
  const { isPending, record } = useEditContext<Contact>();
  const translate = useTranslate();
  const getContactLabel = useContactLabel();
  if (isPending || !record) return null;
  return (
    <div className="flex flex-col gap-6">
      <TopbarBreadcrumb
        links={[
          {
            to: "/contacts",
            label: translate("resources.contacts.name", { smart_count: 2 }),
          },
          {
            to: `/contacts/${record.id}/show`,
            label: getContactLabel(record),
          },
        ]}
        current={translate("ra.action.edit")}
      />
      <PageTitle
        data-region="title"
        title={translate("crm.forms.edit_contact")}
      />
      <Form record={normalizeContactArrayFields(record)}>
        <FormCard
          data-region="form"
          footer={
            <FormSaveBar
              start={
                <DeleteButton
                  label="crm.forms.contact.delete"
                  icon={<Trash2 />}
                  variant="destructive"
                  size="lg"
                  className=""
                />
              }
            >
              <CancelButton icon={null} variant="secondary" size="lg" />
              <SaveButton
                icon={null}
                label="crm.forms.contact.save"
                size="lg"
              />
            </FormSaveBar>
          }
        >
          <ContactInputs />
        </FormCard>
      </Form>
      <div className="flex flex-wrap gap-2">
        <ExportVCardButton />
        <ContactMergeButton />
      </div>
    </div>
  );
};
