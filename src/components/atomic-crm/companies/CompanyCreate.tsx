import { CreateBase, Form, useGetIdentity, useTranslate } from "ra-core";

import { PageTitle } from "../misc/redesign/PageTitle";
import { CompanyFormCard } from "./CompanyInputs";
import { toVendorPayload } from "./vendorFacts";

export const CompanyCreate = () => {
  const { identity } = useGetIdentity();
  const translate = useTranslate();
  return (
    <CreateBase
      redirect="show"
      transform={(values) => {
        // add https:// before website if not present
        if (values.website && !values.website.startsWith("http")) {
          values.website = `https://${values.website}`;
        }
        return toVendorPayload(values);
      }}
    >
      <div className="flex flex-col gap-6">
        <PageTitle
          data-region="title"
          title={translate("crm.forms.new_company")}
        />
        <Form
          defaultValues={{ company_type: "provider", sales_id: identity?.id }}
        >
          <CompanyFormCard saveLabel="resources.companies.action.create" />
        </Form>
      </div>
    </CreateBase>
  );
};
