import {
  email,
  required,
  useRecordContext,
  useTranslate,
  useUpdate,
  useNotify,
  type Validator,
} from "ra-core";
import type { FocusEvent, ClipboardEventHandler } from "react";
import { useFormContext, useWatch } from "react-hook-form";
import { BooleanInput } from "@/components/admin/boolean-input";
import { ReferenceInput } from "@/components/admin/reference-input";
import { TextInput } from "@/components/admin/text-input";
import { SelectInput } from "@/components/admin/select-input";
import { ArrayInput } from "@/components/admin/array-input";
import { SimpleFormIterator } from "@/components/admin/simple-form-iterator";

import ImageEditorField from "../misc/ImageEditorField";
import { isLinkedinUrl } from "../misc/isLinkedInUrl";
import { FormRow, FormSection } from "../misc/redesign/FormSection";
import { isSupabaseBackend } from "../companies/useAccountLinks";
import { StatusSelector } from "../notes";
import type { Sale, Contact } from "../types";
import { AutocompleteCompanyInput } from "../companies/AutocompleteCompanyInput.tsx";
import {
  contactGender,
  translateContactGenderLabel,
  translatePersonalInfoTypeLabel,
} from "./contactModel.ts";
import { ProviderChannelInputs } from "./ProviderChannelInputs";
import { ProviderConflictAlert } from "./ProviderConflictAlert";

const FIELD_CLASS = "min-w-0 flex-[1_1_220px]";

// Without the isRequired flag of required(), a label gets no asterisk next to its drawn text.
const checkRequired = required();
const validateRequired: Validator = (value, values) =>
  checkRequired(value, values);

export const ContactInputs = () => (
  <div>
    {isSupabaseBackend() && (
      <div className="empty:hidden md:pt-7">
        <ProviderConflictAlert />
      </div>
    )}
    <ContactPersonInputs />
    <ContactReachInputs />
    <ContactContextInputs />
  </div>
);

const ContactPersonInputs = () => {
  const translate = useTranslate();
  return (
    <FormSection
      title={translate("crm.forms.contact.person")}
      note={translate("crm.forms.contact.person_note")}
    >
      <FormRow className="items-start">
        <TextInput
          source="first_name"
          label="crm.forms.contact.first_name"
          className={FIELD_CLASS}
          validate={validateRequired}
          helperText={false}
        />
        <TextInput
          source="last_name"
          label="crm.forms.contact.last_name"
          className={FIELD_CLASS}
          validate={validateRequired}
          helperText={false}
        />
      </FormRow>
      <FormRow className="items-start">
        <TextInput
          source="title"
          label="crm.forms.contact.title"
          className={FIELD_CLASS}
          helperText={false}
        />
        <div className={FIELD_CLASS}>
          <ReferenceInput
            source="company_id"
            reference="companies"
            perPage={10}
          >
            <AutocompleteCompanyInput label="crm.forms.contact.practice" />
          </ReferenceInput>
        </div>
      </FormRow>
      <FormRow className="items-start">
        <SelectInput
          source="gender"
          label="crm.forms.contact.gender"
          className={FIELD_CLASS}
          choices={contactGender}
          optionText={(choice) =>
            translateContactGenderLabel(choice, translate)
          }
          optionValue="value"
          translateChoice={false}
          emptyText="crm.forms.contact.gender_placeholder"
          helperText={false}
        />
        <TextInput
          source="linkedin_url"
          label="crm.forms.contact.linkedin"
          className={FIELD_CLASS}
          placeholder="https://www.linkedin.com/in/"
          validate={isLinkedinUrl}
          helperText={false}
        />
      </FormRow>
      <ContactAvatarInput />
    </FormSection>
  );
};

const ContactAvatarInput = () => {
  const [firstName, lastName] = useWatch({ name: ["first_name", "last_name"] });
  const initials =
    `${firstName?.charAt(0) ?? ""}${lastName?.charAt(0) ?? ""}`.toUpperCase();
  return (
    <div className="w-fit">
      <ImageEditorField
        source="avatar"
        type="avatar"
        width={44}
        height={44}
        emptyText={initials}
        linkPosition="right"
      />
    </div>
  );
};

const ContactReachInputs = () => {
  const translate = useTranslate();
  return (
    <FormSection
      title={translate("crm.forms.contact.reach")}
      note={translate("crm.forms.contact.reach_note")}
    >
      {isSupabaseBackend() ? (
        <ProviderChannelInputs />
      ) : (
        <ContactEmailAndPhoneInputs />
      )}
    </FormSection>
  );
};

const ContactEmailAndPhoneInputs = () => {
  const translate = useTranslate();
  const { getValues, setValue } = useFormContext();
  const personalInfoTypes = [
    {
      id: "Work",
      name: translatePersonalInfoTypeLabel("Work", translate),
    },
    {
      id: "Home",
      name: translatePersonalInfoTypeLabel("Home", translate),
    },
    {
      id: "Other",
      name: translatePersonalInfoTypeLabel("Other", translate),
    },
  ];

  // set first and last name based on email
  const handleEmailChange = (email: string) => {
    const { first_name, last_name } = getValues();
    if (first_name || last_name || !email) return;
    const [first, last] = email.split("@")[0].split(".");
    setValue("first_name", first.charAt(0).toUpperCase() + first.slice(1));
    setValue(
      "last_name",
      last ? last.charAt(0).toUpperCase() + last.slice(1) : "",
    );
  };

  const handleEmailPaste: ClipboardEventHandler<
    HTMLTextAreaElement | HTMLInputElement
  > = (e) => {
    const email = e.clipboardData?.getData("text/plain");
    handleEmailChange(email);
  };

  const handleEmailBlur = (
    e: FocusEvent<HTMLTextAreaElement | HTMLInputElement>,
  ) => {
    const email = e.target.value;
    handleEmailChange(email);
  };

  return (
    <>
      <ArrayInput
        source="email_jsonb"
        label="crm.forms.contact.email"
        helperText={false}
      >
        <SimpleFormIterator
          inline
          disableReordering
          disableClear
          className="[&>ul>li]:border-b-0 [&>ul>li]:pb-0"
        >
          <TextInput
            source="email"
            className="w-full"
            helperText={false}
            label={false}
            placeholder={translate("resources.contacts.fields.email")}
            validate={email()}
            onPaste={handleEmailPaste}
            onBlur={handleEmailBlur}
          />
          <SelectInput
            source="type"
            helperText={false}
            label={false}
            optionText="name"
            choices={personalInfoTypes}
            defaultValue="Work"
            className="w-24 min-w-24"
          />
        </SimpleFormIterator>
      </ArrayInput>
      <ArrayInput
        source="phone_jsonb"
        label="crm.forms.contact.phone"
        helperText={false}
      >
        <SimpleFormIterator
          inline
          disableReordering
          disableClear
          className="[&>ul>li]:border-b-0 [&>ul>li]:pb-0"
        >
          <TextInput
            source="number"
            className="w-full"
            helperText={false}
            label={false}
            placeholder={translate("resources.contacts.fields.phone_number")}
          />
          <SelectInput
            source="type"
            helperText={false}
            label={false}
            optionText="name"
            choices={personalInfoTypes}
            defaultValue="Work"
            className="w-24 min-w-24"
          />
        </SimpleFormIterator>
      </ArrayInput>
    </>
  );
};

const ContactContextInputs = () => {
  const translate = useTranslate();
  return (
    <FormSection
      title={translate("crm.forms.contact.context")}
      note={translate("crm.forms.contact.context_note")}
    >
      <TextInput
        source="background"
        label="crm.forms.contact.background"
        inputClassName="h-20 resize-y"
        multiline
        helperText={false}
      />
      <ReferenceInput
        reference="sales"
        source="sales_id"
        sort={{ field: "last_name", order: "ASC" }}
        filter={{
          "disabled@neq": true,
        }}
      >
        <SelectInput
          label="crm.forms.contact.account_manager"
          className="xl:w-[calc(50%-8px)]"
          helperText={false}
          optionText={saleOptionRenderer}
          validate={validateRequired}
        />
      </ReferenceInput>
      <BooleanInput source="has_newsletter" helperText={false} />
    </FormSection>
  );
};

const saleOptionRenderer = (choice: Sale) =>
  `${choice.first_name} ${choice.last_name}`;

export const ContactStatusSelector = () => {
  const record = useRecordContext<Contact>();
  const [update] = useUpdate<Contact>();
  const notify = useNotify();
  if (!record) return null;

  const handleStatusChange = (nextStatus: string) => {
    if (nextStatus === record?.status) return;

    update(
      "contacts",
      {
        id: record.id,
        data: { status: nextStatus },
        previousData: record,
      },
      {
        mutationMode: "optimistic",
        onError: (error) => {
          notify(
            typeof error === "string"
              ? error
              : error?.message || "ra.notification.http_error",
            {
              type: "error",
              messageArgs: {
                _: typeof error === "string" ? error : error?.message,
              },
            },
          );
        },
      },
    );
  };

  return (
    <div className="[&_button]:w-auto">
      <StatusSelector
        status={record?.status}
        setStatus={handleStatusChange}
        triggerClassName="w-full"
      />
    </div>
  );
};
