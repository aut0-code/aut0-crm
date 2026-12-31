import {
  CreateBase,
  Form,
  useGetIdentity,
  useTranslate,
  type MutationMode,
} from "ra-core";
import { Card, CardContent } from "@/components/ui/card";

import { ContactInputs } from "./ContactInputs";
import { FormToolbar } from "../layout/FormToolbar";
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
        <PageTitle
          data-region="title"
          title={translate("crm.forms.new_contact")}
        />
        <div className="flex lg:mr-72">
          <div className="flex-1">
            <Form
              defaultValues={{
                sales_id: identity?.id,
                email_jsonb: defaultEmailJsonb,
                phone_jsonb: defaultPhoneJsonb,
              }}
            >
              <Card>
                <CardContent>
                  <ContactInputs />
                  <FormToolbar />
                </CardContent>
              </Card>
            </Form>
          </div>
        </div>
      </div>
    </CreateBase>
  );
};
