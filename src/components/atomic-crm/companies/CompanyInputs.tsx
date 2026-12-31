import type { ReactNode } from "react";
import { required, useNavigate, useRecordContext, useTranslate } from "ra-core";
import { ReferenceInput } from "@/components/admin/reference-input";
import { TextInput } from "@/components/admin/text-input";
import { SelectInput } from "@/components/admin/select-input";
import { ArrayInput } from "@/components/admin/array-input";
import { SimpleFormIterator } from "@/components/admin/simple-form-iterator";
import { SaveButton } from "@/components/admin/form";
import { Button } from "@/components/ui/button";

import { FormSaveBar } from "../layout/FormToolbar";
import ImageEditorField from "../misc/ImageEditorField";
import { isLinkedinUrl } from "../misc/isLinkedInUrl";
import { FormCard, FormRow, FormSection } from "../misc/redesign/FormSection";
import { useConfigurationContext } from "../root/ConfigurationContext";
import type { Company, CompanyType, Sale } from "../types";
import { CompanyVendorInputs } from "./CompanyVendorInputs";
import { getTranslatedCompanySizeLabel } from "./getTranslatedCompanySizeLabel";
import { sizes } from "./sizes";
import { companyTypeChoices, hasVendorFacts } from "./vendorFacts";

const isUrl = (url: string) => {
  if (!url) return;
  const UrlRegex = new RegExp(
    /^(http:\/\/www\.|https:\/\/www\.|http:\/\/|https:\/\/)?[a-z0-9]+([-.]{1}[a-z0-9]+)*\.[a-z]{2,63}(:[0-9]{1,5})?(\/.*)?$/i,
  );
  if (!UrlRegex.test(url)) {
    return {
      message: "crm.validation.invalid_url",
      args: { _: "Must be a valid URL" },
    };
  }
};

const refuseRcmWithVendorFacts = (
  companyType: CompanyType | null,
  company: Partial<Company>,
) =>
  companyType === "rcm" && hasVendorFacts(company)
    ? "resources.companies.vendor.clear_before_rcm"
    : undefined;

const validateCompanyType = [required(), refuseRcmWithVendorFacts];

const PAIRED_FIELD = "min-w-0 flex-[1_1_220px]";

export const CompanyFormCard = ({
  saveLabel,
  deleteButton,
}: {
  saveLabel: string;
  deleteButton?: ReactNode;
}) => {
  const translate = useTranslate();
  const navigate = useNavigate();
  return (
    <FormCard
      data-region="form"
      footer={
        <FormSaveBar role="toolbar" start={deleteButton}>
          <Button
            type="button"
            variant="secondary"
            size="lg"
            onClick={() => navigate(-1)}
          >
            {translate("ra.action.cancel")}
          </Button>
          <SaveButton className="h-10" icon={null} label={saveLabel} />
        </FormSaveBar>
      }
    >
      <CompanySection />
      <ContactDetailsSection />
      <ContextSection />
    </FormCard>
  );
};

const CompanySection = () => {
  const translate = useTranslate();
  const record = useRecordContext<Company>();
  const { companySectors } = useConfigurationContext();
  const translatedSizes = sizes.map((size) => ({
    ...size,
    name: getTranslatedCompanySizeLabel(size, translate),
  }));
  return (
    <FormSection
      title={translate("crm.forms.company_section")}
      note={translate("crm.forms.company_note")}
    >
      <TextInput
        source="name"
        label={<RequiredLabel source="name" />}
        validate={required()}
        helperText={false}
      />
      <TopAlignedRow>
        <SelectInput
          source="company_type"
          label={<RequiredLabel source="company_type" />}
          choices={companyTypeChoices}
          validate={validateCompanyType}
          helperText={false}
          className={PAIRED_FIELD}
        />
        <SelectInput
          source="sector"
          choices={companySectors}
          optionText="label"
          optionValue="value"
          helperText={false}
          className={PAIRED_FIELD}
        />
      </TopAlignedRow>
      <TopAlignedRow>
        <SelectInput
          source="size"
          choices={translatedSizes}
          helperText={false}
          className={PAIRED_FIELD}
        />
        <TextInput
          source="revenue"
          helperText={false}
          className={PAIRED_FIELD}
        />
      </TopAlignedRow>
      <TextInput source="tax_identifier" helperText={false} />
      <CompanyVendorInputs />
      <div className="self-start">
        <ImageEditorField
          source="logo"
          type="avatar"
          width={60}
          height={60}
          emptyText={record?.name?.charAt(0)}
          linkPosition="bottom"
        />
      </div>
    </FormSection>
  );
};

const ContactDetailsSection = () => {
  const translate = useTranslate();
  return (
    <FormSection
      title={translate("crm.forms.contact_details_section")}
      note={translate("crm.forms.contact_details_note")}
    >
      <TopAlignedRow>
        <TextInput
          source="website"
          helperText={false}
          validate={isUrl}
          className={PAIRED_FIELD}
        />
        <TextInput
          source="linkedin_url"
          helperText={false}
          validate={isLinkedinUrl}
          className={PAIRED_FIELD}
        />
      </TopAlignedRow>
      <TextInput source="phone_number" helperText={false} />
      <TextInput source="address" helperText={false} />
      <TopAlignedRow>
        <TextInput source="city" helperText={false} className={PAIRED_FIELD} />
        <TextInput
          source="zipcode"
          helperText={false}
          className={PAIRED_FIELD}
        />
      </TopAlignedRow>
      <TopAlignedRow>
        <TextInput
          source="state_abbr"
          helperText={false}
          className={PAIRED_FIELD}
        />
        <TextInput
          source="country"
          helperText={false}
          className={PAIRED_FIELD}
        />
      </TopAlignedRow>
    </FormSection>
  );
};

const ContextSection = () => {
  const translate = useTranslate();
  return (
    <FormSection
      title={translate("crm.forms.context_section")}
      note={translate("crm.forms.context_note")}
    >
      <TextInput source="description" multiline helperText={false} />
      <ArrayInput
        source="context_links"
        label={
          <span className="text-foreground">
            {translate("resources.companies.fields.context_links")}
          </span>
        }
        helperText={false}
      >
        <SimpleFormIterator disableReordering fullWidth getItemLabel={false}>
          <TextInput
            source=""
            label={false}
            helperText={false}
            validate={isUrl}
          />
        </SimpleFormIterator>
      </ArrayInput>
      <ReferenceInput
        source="sales_id"
        reference="sales"
        filter={{
          "disabled@neq": true,
        }}
      >
        <SelectInput helperText={false} optionText={saleOptionRenderer} />
      </ReferenceInput>
    </FormSection>
  );
};

const TopAlignedRow = ({ children }: { children: ReactNode }) => (
  <FormRow className="items-start">{children}</FormRow>
);

const RequiredLabel = ({ source }: { source: keyof Company }) => {
  const translate = useTranslate();
  return translate("crm.forms.required_field", {
    field: translate(`resources.companies.fields.${source}`),
  });
};

const saleOptionRenderer = (choice: Sale) =>
  `${choice.first_name} ${choice.last_name}`;
