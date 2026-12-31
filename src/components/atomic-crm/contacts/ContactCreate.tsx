import {
  CreateBase,
  Form,
  useGetIdentity,
  useTranslate,
  type MutationMode,
} from "ra-core";
import { CancelButton } from "@/components/admin/cancel-button";
import { SaveButton } from "@/components/admin/form";

import { ContactInputs } from "./ContactInputs";
import { FormSaveBar } from "../layout/FormToolbar";
import { TopbarBreadcrumb } from "../layout/Topbar";
import { FormCard } from "../misc/redesign/FormSection";
import { PageTitle } from "../misc/redesign/PageTitle";
import {
  cleanupContactForCreate,
  defaultEmailJsonb,
  defaultPhoneJsonb,
} from "./contactModel";
import { useProviderSave } from "./useProviderForm";

export const ContactCreate = ({
  mutationMode,
}: {
  mutationMode?: MutationMode;
}) => {
  const { identity } = useGetIdentity();
  const translate = useTranslate();
  const providerSave = useProviderSave();

  return (
    <CreateBase
      redirect="show"
      transform={cleanupContactForCreate}
      mutationMode={mutationMode}
      {...providerSave}
    >
      <div className="flex flex-col gap-6">
        <TopbarBreadcrumb
          links={[
            {
              to: "/contacts",
              label: translate("resources.contacts.name", { smart_count: 2 }),
            },
          ]}
          current={translate("crm.forms.new_contact")}
        />
        <PageTitle
          data-region="title"
          title={translate("crm.forms.new_contact")}
        />
        <Form
          defaultValues={{
            sales_id: identity?.id,
            email_jsonb: defaultEmailJsonb,
            phone_jsonb: defaultPhoneJsonb,
          }}
        >
          <FormCard
            data-region="form"
            footer={
              <FormSaveBar>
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
      </div>
    </CreateBase>
  );
};
