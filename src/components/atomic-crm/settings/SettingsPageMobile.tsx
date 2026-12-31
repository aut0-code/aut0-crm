import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTheme } from "@/components/admin/use-theme";
import { Link } from "react-router";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ChevronRight, KeyRound, LogOut } from "lucide-react";
import {
  email,
  Form,
  Translate,
  useAuthProvider,
  useDataProvider,
  useGetIdentity,
  useGetOne,
  useLocaleState,
  useLocales,
  useLogout,
  useNotify,
  useTranslate,
} from "ra-core";
import { useCallback, useId } from "react";

import { MobileContent } from "../layout/MobileContent";
import MobileHeader from "../layout/MobileHeader";
import { ChangelogPage } from "../misc/ChangelogPage";
import ImageEditorField from "../misc/ImageEditorField";
import { MobileTitle } from "../misc/MobileTitle";
import { SegmentedControl } from "../misc/redesign/SegmentedControl";
import type { CrmDataProvider } from "../providers/types";
import { config } from "../root/config";
import { getSalesErrorNotification } from "../sales/salesErrorNotification";
import type { SalesFormData } from "../types";
import { AccessSettings } from "./AccessSettings";
import { GoogleConnections } from "./GoogleConnections";
import {
  SettingsCard,
  SettingsFieldRow,
  SettingsFieldRows,
} from "./SettingsCard";
import { CopyPasteRow, InlineEditRow, ROW_CONTENT } from "./SettingsMobileRows";

const ChangePasswordButton = () => {
  const translate = useTranslate();
  const notify = useNotify();
  const { identity } = useGetIdentity();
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
      notify(`${e}`, { type: "error" });
    },
  });

  return (
    <Button type="button" variant="secondary" onClick={() => updatePassword()}>
      <KeyRound />
      {translate("crm.profile.password.change")}
    </Button>
  );
};

export const SettingsPageMobile = () => {
  const translate = useTranslate();
  const authProvider = useAuthProvider();
  const logout = useLogout();

  if (!authProvider) return null;

  return (
    <>
      <MobileHeader>
        <MobileTitle>{translate("crm.settings.title")}</MobileTitle>
      </MobileHeader>
      <MobileContent>
        <div className="flex flex-col gap-4">
          <ProfileSection />
          <AccessSettings />
          <GoogleConnections />
          <PreferencesSection />
          <InboundEmailSection />
          <McpServerSection />
          <AboutSection />
          <ChangePasswordButton />
          <Button
            type="button"
            variant="destructive"
            onClick={() => logout({}, undefined, false)}
          >
            <LogOut />
            <Translate i18nKey="ra.auth.logout">Log out</Translate>
          </Button>
        </div>
      </MobileContent>
    </>
  );
};

SettingsPageMobile.path = "/settings";

const ProfileSection = () => {
  const { identity, refetch: refetchIdentity } = useGetIdentity();
  const { data, refetch: refetchUser } = useGetOne("sales", {
    id: identity?.id,
  });
  const translate = useTranslate();
  const notify = useNotify();
  const dataProvider = useDataProvider<CrmDataProvider>();
  const queryClient = useQueryClient();

  const saveField = useCallback(
    async (field: string, value: string | string[]) => {
      if (!identity || !data) return;
      const current = data[field as keyof typeof data];
      if (JSON.stringify(value) === JSON.stringify(current)) return;

      const queryKey = [
        "sales",
        "getOne",
        { id: String(identity.id), meta: undefined },
      ];
      queryClient.setQueryData(queryKey, (old: any) =>
        old ? { ...old, [field]: value } : old,
      );

      try {
        await dataProvider.salesUpdate(identity.id, {
          ...data,
          [field]: value,
        } as SalesFormData);
        refetchIdentity();
        refetchUser();
      } catch (error) {
        await refetchUser();
        refetchIdentity();
        const { message, args } = getSalesErrorNotification(error);
        notify(message, {
          type: "error",
          messageArgs: { ...args, _: "An error occurred. Please try again" },
        });
      }
    },
    [
      identity,
      data,
      dataProvider,
      refetchIdentity,
      refetchUser,
      notify,
      queryClient,
    ],
  );

  const handleAvatarUpdate = useCallback(
    async (values: SalesFormData) => {
      if (!data) return;
      try {
        await dataProvider.salesUpdate(data.id, values);
        refetchIdentity();
        refetchUser();
      } catch {
        notify("crm.profile.update_error", {
          type: "error",
          messageArgs: { _: "An error occurred. Please try again." },
        });
      }
    },
    [data, dataProvider, refetchIdentity, refetchUser, notify],
  );

  if (!identity || !data) return null;

  return (
    <SettingsCard title={translate("crm.profile.title")}>
      <SettingsFieldRows>
        <SettingsFieldRow className="flex items-center py-2">
          <Form record={data}>
            <ImageEditorField
              source="avatar"
              type="avatar"
              onSave={handleAvatarUpdate}
              linkPosition="right"
            />
          </Form>
        </SettingsFieldRow>
        <InlineEditRow
          label={translate("resources.sales.fields.first_name")}
          value={data.first_name ?? ""}
          onSave={(v) => saveField("first_name", v)}
        />
        <InlineEditRow
          label={translate("resources.sales.fields.last_name")}
          value={data.last_name ?? ""}
          onSave={(v) => saveField("last_name", v)}
        />
        <InlineEditRow
          label={translate("resources.sales.fields.email")}
          value={data.email ?? ""}
          onSave={(v) => saveField("email", v)}
          type="email"
        />
        <SecondaryEmailRows
          emails={data.secondary_emails ?? []}
          onSave={(emails) => saveField("secondary_emails", emails)}
        />
      </SettingsFieldRows>
      <p className="text-sm leading-[1.45] text-muted-foreground">
        {translate("crm.profile.secondary_emails_help")}
      </p>
    </SettingsCard>
  );
};

const validateEmail = email();

const SecondaryEmailRows = ({
  emails,
  onSave,
}: {
  emails: string[];
  onSave: (emails: string[]) => void;
}) => {
  const translate = useTranslate();
  const notify = useNotify();
  const label = translate("resources.sales.fields.secondary_email");

  const saveValidated = useCallback(
    (value: string, nextEmails: string[]) => {
      if (value && validateEmail(value, {})) {
        notify("crm.profile.secondary_email_invalid", {
          type: "error",
          messageArgs: { email: value },
        });
        return;
      }
      onSave(nextEmails);
    },
    [notify, onSave],
  );

  return (
    <>
      {emails.map((email, index) => (
        <InlineEditRow
          key={index}
          label={`${label} ${index + 1}`}
          value={email}
          type="email"
          onSave={(value) =>
            saveValidated(
              value,
              value
                ? emails.map((current, i) => (i === index ? value : current))
                : emails.filter((_, i) => i !== index),
            )
          }
        />
      ))}
      <InlineEditRow
        key={`add-${emails.length}`}
        label={translate("crm.profile.add_secondary_email")}
        value=""
        type="email"
        onSave={(value) => saveValidated(value, [...emails, value])}
      />
    </>
  );
};

const PreferencesSection = () => {
  const translate = useTranslate();

  return (
    <SettingsCard title={translate("crm.settings.preferences")}>
      <SettingsFieldRows>
        <LanguageRow />
        <ThemeRow />
      </SettingsFieldRows>
    </SettingsCard>
  );
};

const LanguageRow = () => {
  const translate = useTranslate();
  const id = useId();
  const locales = useLocales();
  const [locale, setLocale] = useLocaleState();

  if (locales.length <= 1) return null;

  const localeItems = locales.map(({ locale, name }) => ({
    value: locale,
    label: name,
  }));

  return (
    <SettingsFieldRow className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2">
      <Label htmlFor={id}>{translate("crm.language")}</Label>
      <Select
        value={locale}
        onValueChange={(value) => value && setLocale(value)}
        items={localeItems}
      >
        <SelectTrigger id={id}>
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
    </SettingsFieldRow>
  );
};

const THEMES = ["system", "light", "dark"] as const;

const ThemeRow = () => {
  const translate = useTranslate();
  const { theme, setTheme } = useTheme();
  const labelId = useId();

  return (
    <SettingsFieldRow className="flex flex-col gap-2 py-3.5">
      <p id={labelId} className="text-sm leading-[1.45] font-medium">
        {translate("crm.theme.label")}
      </p>
      <SegmentedControl
        aria-labelledby={labelId}
        className="flex [&>button]:flex-1 [&>button]:px-1"
        options={THEMES.map((value) => ({
          value,
          label: translate(`crm.theme.${value}`),
        }))}
        value={theme}
        onChange={setTheme}
      />
    </SettingsFieldRow>
  );
};

const InboundEmailSection = () => {
  const translate = useTranslate();

  if (!config.inboundEmail) return null;

  return (
    <SettingsCard
      title={translate("crm.profile.inbound.title")}
      description={translate("crm.profile.inbound.description", {
        field: "Cc:",
      })}
    >
      <SettingsFieldRows>
        <CopyPasteRow value={config.inboundEmail} />
      </SettingsFieldRows>
    </SettingsCard>
  );
};

const McpServerSection = () => {
  const translate = useTranslate();

  return (
    <SettingsCard
      title={translate("crm.profile.mcp.title")}
      description={translate("crm.profile.mcp.description")}
    >
      <SettingsFieldRows>
        <CopyPasteRow value={`${config.supabaseUrl}/functions/v1/mcp`} />
      </SettingsFieldRows>
    </SettingsCard>
  );
};

const AboutSection = () => {
  const translate = useTranslate();

  return (
    <SettingsCard title={translate("crm.settings.about")}>
      <SettingsFieldRows>
        <SettingsFieldRow className="px-0">
          <Link to={ChangelogPage.path} className={ROW_CONTENT}>
            {translate("crm.changelog.title")}
            <ChevronRight className="size-[18px] shrink-0 stroke-[1.75] text-muted-foreground" />
          </Link>
        </SettingsFieldRow>
      </SettingsFieldRows>
    </SettingsCard>
  );
};
