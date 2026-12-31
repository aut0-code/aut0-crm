import type { Meta } from "@storybook/react-vite";
import type { ReactNode } from "react";
import { EditBase, Form } from "ra-core";
import { Create } from "@/components/admin/create";
import { SaveButton } from "@/components/admin/form";
import { FormToolbar } from "@/components/admin/simple-form";
import {
  StoryWrapper,
  buildCompany,
  buildContact,
  buildDealWithRequiredFieldsOnly,
} from "@/test/StoryWrapper";
import type { Deal } from "../types";
import { DealInputs } from "./DealInputs";
import { NEW_DEAL_TERMS } from "./dealUtils";

const meta = {
  title: "Atomic CRM/Deals/DealInputs",
  parameters: {
    layout: "fullscreen",
  },
} satisfies Meta;

export default meta;

const defaultData = {
  companies: [{ id: 1, name: "Smith Corp", sales_id: 0 }],
  contacts: [
    buildContact({
      company_id: 1,
      first_name: "Ada",
      id: 1,
      last_name: "Lovelace",
    }),
  ],
};

export const CreateForm = ({
  children,
  data = defaultData,
  onSave,
}: {
  children?: ReactNode;
  data?: any;
  onSave?: (deal: Deal) => void;
}) => (
  <StoryWrapper data={data}>
    <Create resource="deals" mutationOptions={{ onSuccess: onSave }}>
      <Form
        className="flex flex-col gap-4"
        defaultValues={{
          contact_ids: [],
          index: 0,
          sales_id: 0,
          ...NEW_DEAL_TERMS,
        }}
      >
        <DealInputs />
        <FormToolbar>
          <SaveButton />
        </FormToolbar>
      </Form>
    </Create>
    {children}
  </StoryWrapper>
);

export const EditForm = ({
  stage = "won",
  onSave,
  deal,
  data,
}: {
  stage?: string;
  onSave?: (deal: Deal) => void;
  deal?: Partial<Deal>;
  data?: any;
}) => (
  <StoryWrapper
    data={{
      ...defaultData,
      companies: [buildCompany()],
      deals: [
        buildDealWithRequiredFieldsOnly({
          stage,
          company_id: 1,
          contact_ids: [],
          onboarded_on: null,
          first_used_on: null,
          ...deal,
        }),
      ],
      ...data,
    }}
  >
    <EditBase
      resource="deals"
      id={1}
      mutationMode="pessimistic"
      redirect={false}
      mutationOptions={{ onSuccess: onSave }}
    >
      <Form className="flex flex-col gap-4">
        <DealInputs />
        <FormToolbar>
          <SaveButton />
        </FormToolbar>
      </Form>
    </EditBase>
  </StoryWrapper>
);
