import {
  email,
  required,
  useGetIdentity,
  useNavigate,
  useRecordContext,
  useTranslate,
} from "ra-core";
import { BooleanInput } from "@/components/admin/boolean-input";
import { SaveButton } from "@/components/admin/form";
import { TextInput } from "@/components/admin/text-input";
import { Button } from "@/components/ui/button";

import { FormSaveBar } from "../layout/FormToolbar";
import { FormCard, FormRow, FormSection } from "../misc/redesign/FormSection";
import type { Sale } from "../types";

const PAIRED_FIELD = "min-w-0 flex-[1_1_220px]";

export function SalesFormCard() {
  const translate = useTranslate();
  const navigate = useNavigate();
  const { identity } = useGetIdentity();
  const record = useRecordContext<Sale>();
  const isOwnAccount = record?.id === identity?.id;
  return (
    <FormCard
      footer={
        <FormSaveBar role="toolbar">
          <Button
            type="button"
            variant="secondary"
            onClick={() => navigate(-1)}
          >
            {translate("ra.action.cancel")}
          </Button>
          <SaveButton />
        </FormSaveBar>
      }
    >
      <FormSection title={translate("crm.forms.contact_details_section")}>
        <FormRow className="items-start">
          <TextInput
            source="first_name"
            validate={required()}
            helperText={false}
            className={PAIRED_FIELD}
          />
          <TextInput
            source="last_name"
            validate={required()}
            helperText={false}
            className={PAIRED_FIELD}
          />
        </FormRow>
        <TextInput
          source="email"
          validate={[required(), email()]}
          helperText={false}
        />
      </FormSection>
      <FormSection title={translate("crm.settings.sections.access")}>
        <BooleanInput
          source="administrator"
          readOnly={isOwnAccount}
          helperText={false}
        />
        <BooleanInput
          source="disabled"
          readOnly={isOwnAccount}
          helperText={false}
        />
      </FormSection>
    </FormCard>
  );
}
