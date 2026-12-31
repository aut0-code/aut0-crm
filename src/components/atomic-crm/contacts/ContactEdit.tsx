import { Card, CardContent } from "@/components/ui/card";
import {
  EditBase,
  Form,
  RecordContextProvider,
  useEditContext,
  useGetOne,
  useTranslate,
  type MutationMode,
} from "ra-core";

import { isSupabaseBackend } from "../companies/useAccountLinks";
import type { Contact } from "../types";
import { ContactAside } from "./ContactAside";
import { ContactInputs } from "./ContactInputs";
import { ContactLoadStatus } from "./ContactLoadStatus";
import { FormToolbar } from "../layout/FormToolbar";
import { PageTitle } from "../misc/redesign/PageTitle";
import {
  cleanupContactForEdit,
  defaultEmailJsonb,
  defaultPhoneJsonb,
} from "./contactModel";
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
  if (isPending || !record) return null;
  return (
    <div className="flex flex-col gap-6">
      <PageTitle
        data-region="title"
        title={translate("crm.forms.edit_contact")}
      />
      <div className="flex flex-wrap gap-8">
        <Form
          className="flex flex-1 flex-col gap-4"
          record={normalizeContactArrayFields(record)}
        >
          <Card>
            <CardContent>
              <ContactInputs />
              <FormToolbar />
            </CardContent>
          </Card>
        </Form>

        <ContactEditAside record={record} />
      </div>
    </div>
  );
};

/**
 * Status and tag changes only update the record that is cached without `meta`,
 * which is not the one that a provider edit reads.
 */
const ContactEditAside = ({ record }: { record: Contact }) => {
  const { data = record } = useGetOne<Contact>(
    "contacts",
    { id: record.id },
    { enabled: isSupabaseBackend() },
  );
  return (
    <RecordContextProvider value={data}>
      <ContactAside link="show" />
    </RecordContextProvider>
  );
};
