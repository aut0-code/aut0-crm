import {
  ChoicesContextProvider,
  email,
  useChoicesContext,
  useRecordContext,
  useTranslate,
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
import { validateRequired } from "../misc/validateRequired";
import { FormRow, FormSection } from "../misc/redesign/FormSection";
import { isUploadedImageSrc } from "../misc/redesign/avatarUtils";
import { isSupabaseBackend } from "../companies/useAccountLinks";
import { StatusSelector } from "../notes";
import { getSaleName } from "../sales/useOtherAccountManagers";
import type { Sale, Contact } from "../types";
import { AutocompleteCompanyInput } from "../companies/AutocompleteCompanyInput.tsx";
import { Avatar } from "./Avatar";
import { ContactTagsInput } from "./ContactTagsInput";
import {
  contactGender,
  translateContactGenderLabel,
  translatePersonalInfoTypeLabel,
} from "./contactModel.ts";
import { ProviderChannelInputs } from "./ProviderChannelInputs";
import { ProviderConflictAlert } from "./ProviderConflictAlert";
import { useContactStatusUpdate } from "./useContactStatusUpdate";

const FIELD_CLASS = "min-w-0 flex-[1_1_220px]";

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
  const [first_name, last_name, avatar] = useWatch({
    name: ["first_name", "last_name", "avatar"],
  });
  const hasPreview = first_name || last_name || isUploadedImageSrc(avatar?.src);
  return (
    <div className="w-fit">
      <ImageEditorField
        source="avatar"
        type="avatar"
        width={44}
        height={44}
        preview={
          hasPreview && (
            <Avatar record={{ first_name, last_name, avatar }} width={44} />
          )
        }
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
  const record = useRecordContext<Contact>();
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
      <FormRow className="items-start">
        <ReferenceInput
          reference="sales"
          source="sales_id"
          sort={{ field: "last_name", order: "ASC" }}
          filter={{
            "disabled@neq": true,
          }}
        >
          <AccountManagerSelect
            className={record ? FIELD_CLASS : "xl:w-[calc(50%-8px)]"}
            // The database gives a new contact without an owner to its creator.
            allowsNobody={!!record}
          />
        </ReferenceInput>
        {record && <ContactTagsInput className={FIELD_CLASS} />}
      </FormRow>
      <BooleanInput source="has_newsletter" helperText={false} />
    </FormSection>
  );
};

const NOBODY_ID = "";

const AccountManagerSelect = ({
  className,
  allowsNobody,
}: {
  className: string;
  allowsNobody: boolean;
}) => {
  const translate = useTranslate();
  const choices = useChoicesContext<Sale>();
  const nobody = translate("crm.contacts.assign.nobody");
  return (
    <ChoicesContextProvider
      value={
        !allowsNobody || choices.isPending || choices.error
          ? choices
          : {
              ...choices,
              allChoices: [{ id: NOBODY_ID }, ...(choices.allChoices ?? [])],
            }
      }
    >
      <SelectInput
        label="crm.forms.contact.account_manager"
        className={className}
        helperText={false}
        optionText={(choice: Sale) =>
          choice.id === NOBODY_ID ? nobody : getSaleName(choice)
        }
        emptyValue={NOBODY_ID}
        emptyText={allowsNobody ? nobody : undefined}
        clearable={false}
      />
    </ChoicesContextProvider>
  );
};

export const ContactStatusSelector = () => {
  const record = useRecordContext<Contact>();
  const updateStatus = useContactStatusUpdate(record);
  if (!record) return null;

  return (
    <div className="[&_button]:w-auto">
      <StatusSelector
        status={record.status}
        setStatus={updateStatus}
        triggerClassName="w-full"
      />
    </div>
  );
};
