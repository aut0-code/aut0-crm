import { useMutation } from "@tanstack/react-query";
import { Check, Copy, Pencil } from "lucide-react";
import {
  email,
  Form,
  useDataProvider,
  useGetIdentity,
  useGetOne,
  useLocaleState,
  useLocales,
  useNotify,
  useRecordContext,
  useTranslate,
} from "ra-core";
import { useId, useState } from "react";
import { useFormState } from "react-hook-form";
import { ArrayInput } from "@/components/admin/array-input";
import { SaveButton } from "@/components/admin/form";
import { SimpleFormIterator } from "@/components/admin/simple-form-iterator";
import { TextInput } from "@/components/admin/text-input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useIsMobile } from "@/hooks/use-mobile";

import { FormSaveBar } from "../layout/FormToolbar";
import { MobileContent } from "../layout/MobileContent";
import MobileHeader from "../layout/MobileHeader";
import ImageEditorField from "../misc/ImageEditorField";
import { MobileTitle } from "../misc/MobileTitle";
import { DetailItem, DetailList } from "../misc/redesign/DetailList";
import { FormCard, FormRow, FormSection } from "../misc/redesign/FormSection";
import { PageTitle } from "../misc/redesign/PageTitle";
import type { CrmDataProvider } from "../providers/types";
import { config } from "../root/config";
import { getSalesErrorNotification } from "../sales/salesErrorNotification";
import type { Sale, SalesFormData } from "../types";

export const ProfilePage = () => {
  const [isEditMode, setEditMode] = useState(false);
  const { identity, refetch: refetchIdentity } = useGetIdentity();
  const { data, refetch: refetchUser } = useGetOne("sales", {
    id: identity?.id,
  });
  const translate = useTranslate();
  const isMobile = useIsMobile();
  const notify = useNotify();
  const dataProvider = useDataProvider<CrmDataProvider>();

  const { mutate } = useMutation({
    mutationKey: ["signup"],
    mutationFn: async (data: SalesFormData) => {
      if (!identity) {
        throw new Error(
          translate("crm.profile.record_not_found", {
            _: "Record not found",
          }),
        );
      }
      return dataProvider.salesUpdate(identity.id, data);
    },
    onSuccess: () => {
      refetchIdentity();
      refetchUser();
      setEditMode(false);
      notify("crm.profile.updated", {
        messageArgs: {
          _: "Your profile has been updated",
        },
      });
    },
    onError: (error) => {
      refetchIdentity();
      refetchUser();
      const { message, args } = getSalesErrorNotification(error);
      notify(message, {
        type: "error",
        messageArgs: { ...args, _: "An error occurred. Please try again" },
      });
    },
  });

  if (!identity) return null;

  const handleOnSubmit = async (values: any) => {
    mutate(values);
  };

  const title = translate("crm.profile.title");
  const form = (
    <Form onSubmit={handleOnSubmit} record={data}>
      <ProfileForm isEditMode={isEditMode} setEditMode={setEditMode} />
    </Form>
  );

  if (isMobile) {
    return (
      <>
        <MobileHeader>
          <MobileTitle>{title}</MobileTitle>
        </MobileHeader>
        <MobileContent>{form}</MobileContent>
      </>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <PageTitle title={title} />
      {form}
    </div>
  );
};

const ProfileForm = ({
  isEditMode,
  setEditMode,
}: {
  isEditMode: boolean;
  setEditMode: (value: boolean) => void;
}) => {
  const notify = useNotify();
  const translate = useTranslate();
  const record = useRecordContext<Sale>();
  const { identity, refetch } = useGetIdentity();
  const { isDirty } = useFormState();
  const dataProvider = useDataProvider<CrmDataProvider>();

  const { mutate: updatePassword } = useMutation({
    mutationKey: ["updatePassword"],
    mutationFn: async () => {
      if (!identity) {
        throw new Error(
          translate("crm.profile.record_not_found", {
            _: "Record not found",
          }),
        );
      }
      return dataProvider.updatePassword(identity.id);
    },
    onSuccess: () => {
      notify("crm.profile.password_reset_sent", {
        messageArgs: {
          _: "A reset password email has been sent to your email address",
        },
      });
    },
    onError: (e) => {
      notify(`${e}`, {
        type: "error",
      });
    },
  });

  const { mutate: mutateSale } = useMutation({
    mutationKey: ["signup"],
    mutationFn: async (data: SalesFormData) => {
      if (!record) {
        throw new Error(
          translate("crm.profile.record_not_found", {
            _: "Record not found",
          }),
        );
      }
      return dataProvider.salesUpdate(record.id, data);
    },
    onSuccess: () => {
      refetch();
      notify("crm.profile.updated", {
        messageArgs: {
          _: "Your profile has been updated",
        },
      });
    },
    onError: () => {
      notify("crm.profile.update_error", {
        type: "error",
        messageArgs: {
          _: "An error occurred. Please try again.",
        },
      });
    },
  });
  if (!identity) return null;

  const handleClickOpenPasswordChange = () => {
    updatePassword();
  };

  const handleAvatarUpdate = async (values: any) => {
    mutateSale(values);
  };

  return (
    <FormCard
      footer={
        <FormSaveBar
          start={
            !isEditMode && (
              <Button
                variant="secondary"
                type="button"
                onClick={handleClickOpenPasswordChange}
              >
                {translate("crm.profile.password.change")}
              </Button>
            )
          }
        >
          <Button
            type="button"
            variant="secondary"
            onClick={() => setEditMode(!isEditMode)}
          >
            {!isEditMode && <Pencil />}
            {isEditMode
              ? translate("ra.action.cancel")
              : translate("ra.action.edit")}
          </Button>
          {isEditMode && <SaveButton disabled={!isDirty} />}
        </FormSaveBar>
      }
    >
      <FormSection title={translate("crm.forms.contact_details_section")}>
        <ImageEditorField
          source="avatar"
          type="avatar"
          onSave={handleAvatarUpdate}
          linkPosition="right"
        />
        {isEditMode ? <ProfileInputs /> : <ProfileDetails />}
        <LanguageSelector />
      </FormSection>
      {config.inboundEmail && (
        <FormSection
          title={translate("crm.profile.inbound.title")}
          note={translate("crm.profile.inbound.description", { field: "Cc:" })}
        >
          <CopyPaste value={config.inboundEmail} />
        </FormSection>
      )}
      <FormSection
        title={translate("crm.profile.mcp.title")}
        note={translate("crm.profile.mcp.description")}
      >
        <CopyPaste value={`${config.supabaseUrl}/functions/v1/mcp`} />
      </FormSection>
    </FormCard>
  );
};

const LanguageSelector = () => {
  const translate = useTranslate();
  const id = useId();
  const locales = useLocales();
  const [locale, setLocale] = useLocaleState();

  if (locales.length <= 1) {
    return null;
  }

  const localeItems = locales.map(({ locale, name }) => ({
    value: locale,
    label: name,
  }));

  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{translate("crm.language")}</Label>
      <Select
        value={locale}
        onValueChange={(value) => value && setLocale(value)}
        items={localeItems}
      >
        <SelectTrigger id={id} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {locales.map((language) => (
            <SelectItem key={language.locale} value={language.locale}>
              {language.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
};

const PAIRED_FIELD = "min-w-0 flex-[1_1_220px]";

const ProfileInputs = () => {
  const translate = useTranslate();
  return (
    <>
      <FormRow className="items-start">
        <TextInput
          source="first_name"
          label="resources.sales.fields.first_name"
          helperText={false}
          className={PAIRED_FIELD}
        />
        <TextInput
          source="last_name"
          label="resources.sales.fields.last_name"
          helperText={false}
          className={PAIRED_FIELD}
        />
      </FormRow>
      <TextInput
        source="email"
        label="resources.sales.fields.email"
        helperText={false}
      />
      <ArrayInput
        source="secondary_emails"
        label="resources.sales.fields.secondary_emails"
        helperText={false}
        className="[&>label]:text-foreground"
      >
        <SimpleFormIterator
          resource="sales"
          disableReordering
          fullWidth
          getItemLabel={false}
        >
          <TextInput
            source=""
            label={false}
            helperText={false}
            validate={email()}
            placeholder={translate("resources.sales.fields.email")}
          />
        </SimpleFormIterator>
      </ArrayInput>
    </>
  );
};

const ProfileDetails = () => {
  const translate = useTranslate();
  const record = useRecordContext<Sale>();
  return (
    <DetailList className="mt-0">
      <DetailItem label={translate("resources.sales.fields.first_name")}>
        {record?.first_name}
      </DetailItem>
      <DetailItem label={translate("resources.sales.fields.last_name")}>
        {record?.last_name}
      </DetailItem>
      <DetailItem label={translate("resources.sales.fields.email")}>
        {record?.email}
      </DetailItem>
      <DetailItem label={translate("resources.sales.fields.secondary_emails")}>
        {record?.secondary_emails?.join(", ") ||
          translate("crm.profile.no_secondary_emails")}
      </DetailItem>
    </DetailList>
  );
};

const CopyPaste = ({ value }: { value: string }) => {
  const translate = useTranslate();
  const [copied, setCopied] = useState(false);
  const handleCopy = () => {
    setCopied(true);
    navigator.clipboard.writeText(value);
    setTimeout(() => {
      setCopied(false);
    }, 1500);
  };
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              type="button"
              onClick={handleCopy}
              variant="secondary"
              className="w-full justify-between"
            />
          }
        >
          <span className="truncate">{value}</span>
          {copied ? <Check /> : <Copy />}
        </TooltipTrigger>
        <TooltipContent>
          <p>
            {copied
              ? translate("crm.common.copied")
              : translate("crm.common.copy")}
          </p>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
};

ProfilePage.path = "/profile";
