/* eslint-disable react-refresh/only-export-components */
import { useQueryClient } from "@tanstack/react-query";
import { RotateCcw } from "lucide-react";
import type { RaRecord } from "ra-core";
import {
  EditBase,
  Form,
  useAuthenticated,
  useCanAccess,
  useEditContext,
  useGetList,
  useInput,
  useNotify,
  useStoreContext,
  useTranslate,
} from "ra-core";
import { useCallback, useMemo } from "react";
import { useFormContext } from "react-hook-form";
import { Navigate } from "react-router";
import { Button } from "@/components/ui/button";
import { toSlug } from "@/lib/toSlug";
import { SaveButton } from "@/components/admin/form";
import { SelectInput } from "@/components/admin/select-input";
import { TextInput } from "@/components/admin/text-input";

import { isSupabaseBackend } from "../companies/useAccountLinks";
import { FormSaveBar } from "../layout/FormToolbar";
import ImageEditorField from "../misc/ImageEditorField";
import { FormCard, FormSection } from "../misc/redesign/FormSection";
import { ListSkeleton } from "../misc/redesign/ListSkeleton";
import { PageTitle } from "../misc/redesign/PageTitle";
import {
  CONFIGURATION_STORE_KEY,
  useConfigurationContext,
  useConfigurationUpdater,
  type ConfigurationContextValue,
} from "../root/ConfigurationContext";
import { defaultConfiguration } from "../root/defaultConfiguration";
import { resolveConfiguration } from "../root/useConfigurationLoader";
import { AccessSettings } from "./AccessSettings";
import { GoogleConnections } from "./GoogleConnections";
import { SettingsListInput } from "./SettingsListInput";
import { SettingsTags } from "./SettingsTags";

const ACCESS_SECTION = {
  id: "access",
  label: "crm.settings.sections.access",
};

const GOOGLE_CONNECTIONS_SECTION = {
  id: "google-connections",
  label: "crm.settings.sections.google_connections",
};

const CONFIGURATION_SECTIONS = [
  {
    id: "branding",
    label: "crm.settings.sections.branding",
    fallback: "Branding",
  },
  {
    id: "companies",
    label: "resources.companies.name",
    fallback: "Companies",
  },
  { id: "deals", label: "resources.deals.name", fallback: "Deals" },
  { id: "notes", label: "resources.notes.name", fallback: "Notes" },
  { id: "tasks", label: "resources.tasks.name", fallback: "Tasks" },
  { id: "tags", label: "resources.tags.name", fallback: "Tags" },
];

type ListItem = { value?: string; label?: string };

const getItemValue = ({ value, label }: ListItem) =>
  value || toSlug(label ?? "");

/** Ensure every item in a { value, label } array has a value (slug from label). */
const ensureValues = (items: ListItem[] | undefined) =>
  items?.map((item) => ({ ...item, value: getItemValue(item) }));

type ValidateItemsInUseMessages = {
  duplicate?: (displayName: string, duplicates: string[]) => string;
  inUse?: (displayName: string, inUse: string[]) => string;
  validating?: string;
};

/**
 * Validate that no items were removed if they are still referenced by existing deals.
 * Also rejects duplicate slug values.
 * Returns undefined if valid, or an error message string.
 */
export const validateItemsInUse = (
  items: { value: string; label: string }[] | undefined,
  deals: RaRecord[] | undefined,
  fieldName: string,
  displayName: string,
  messages?: ValidateItemsInUseMessages,
) => {
  if (!items) return undefined;
  // Check for duplicate slugs
  const slugs = items.map((i) => i.value || toSlug(i.label));
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const slug of slugs) {
    if (seen.has(slug)) duplicates.add(slug);
    seen.add(slug);
  }
  if (duplicates.size > 0) {
    const duplicatesList = [...duplicates];
    return (
      messages?.duplicate?.(displayName, duplicatesList) ??
      `Duplicate ${displayName}: ${duplicatesList.join(", ")}`
    );
  }
  // Check that no in-use value was removed (skip if deals haven't loaded)
  if (!deals) return messages?.validating ?? "Validating…";
  const values = new Set(slugs);
  const inUse = [
    ...new Set(
      deals
        .flatMap((deal) => [deal[fieldName]].flat() as string[])
        .filter((value) => value && !values.has(value)),
    ),
  ];
  if (inUse.length > 0) {
    return (
      messages?.inUse?.(displayName, inUse) ??
      `Cannot remove ${displayName} that are still used by deals: ${inUse.join(", ")}`
    );
  }
  return undefined;
};

const getCurrencyChoices = () => {
  const displayNames = new Intl.DisplayNames(
    typeof navigator !== "undefined"
      ? (navigator.languages as string[])
      : ["en"],
    { type: "currency" },
  );
  return Intl.supportedValuesOf("currency").map((code) => ({
    id: code,
    name: `${code} – ${displayNames.of(code)}`,
  }));
};

const keepKnownStages = (
  selected: (string | null)[] | undefined,
  stages: ListItem[] | undefined,
) => {
  const stageValues = stages?.map(getItemValue) ?? [];
  return selected?.filter((value) => value && stageValues.includes(value));
};

const transformFormValues = (data: Record<string, any>) => ({
  config: {
    title: data.title,
    lightModeLogo: data.lightModeLogo,
    darkModeLogo: data.darkModeLogo,
    currency: data.currency,
    companySectors: ensureValues(data.companySectors),
    dealCategories: ensureValues(data.dealCategories),
    taskTypes: ensureValues(data.taskTypes),
    dealStages: ensureValues(data.dealStages),
    dealPipelineStatuses: keepKnownStages(
      data.dealPipelineStatuses,
      data.dealStages,
    ),
    noteStatuses: ensureValues(data.noteStatuses),
  } as ConfigurationContextValue,
});

const HIDE_CLEAR_BUTTON = "[&_button[aria-label]]:hidden";
const SETTINGS_FORM_RECORD = { id: 1 };
const SETTINGS_FORM_RESET_OPTIONS = { keepDirtyValues: true };
const SETTINGS_QUERY_OPTIONS = {
  staleTime: 0,
  refetchOnMount: "always" as const,
};

export const SettingsPage = () => {
  const translate = useTranslate();
  const { isPending: isPendingAuthenticated } = useAuthenticated();
  const { canAccess: canEditConfiguration, isPending: isPendingCanAccess } =
    useCanAccess({
      action: "edit",
      resource: "configuration",
      enabled: !isPendingAuthenticated,
    });

  if (isPendingAuthenticated || isPendingCanAccess) {
    return (
      <ListSkeleton
        aria-label={translate("crm.common.loading")}
        className="max-w-[1000px]"
      />
    );
  }
  if (!canEditConfiguration && !isSupabaseBackend()) {
    return <Navigate to="/access-denied" />;
  }

  return (
    <div className="flex flex-col gap-6">
      <PageTitle title={translate("crm.settings.title")} />
      <div className="flex gap-8">
        <SettingsNavigation
          sections={[
            ...(isSupabaseBackend()
              ? [ACCESS_SECTION, GOOGLE_CONNECTIONS_SECTION]
              : []),
            ...(canEditConfiguration ? CONFIGURATION_SECTIONS : []),
          ]}
        />
        <div className="flex max-w-[1000px] min-w-0 flex-1 flex-col gap-6">
          <AccessSettings />
          <GoogleConnections />
          {canEditConfiguration && <ConfigurationSettings />}
        </div>
      </div>
    </div>
  );
};

SettingsPage.path = "/settings";

const SettingsNavigation = ({
  sections,
}: {
  sections: { id: string; label: string }[];
}) => {
  const translate = useTranslate();
  return (
    <nav className="hidden w-48 shrink-0 md:block">
      <div className="sticky top-4 flex flex-col gap-1">
        {sections.map((section) => (
          <button
            key={section.id}
            type="button"
            onClick={() => {
              document
                .getElementById(section.id)
                ?.scrollIntoView({ behavior: "smooth" });
            }}
            className="w-full rounded-lg px-3 py-2 text-left text-[14.5px] leading-[1.45] text-foreground-soft transition-colors duration-150 hover:bg-panel hover:text-foreground"
          >
            {translate(section.label, { smart_count: 2 })}
          </button>
        ))}
      </div>
    </nav>
  );
};

const ConfigurationSettings = () => {
  const updateConfiguration = useConfigurationUpdater();
  const notify = useNotify();
  const queryClient = useQueryClient();

  return (
    <EditBase
      resource="configuration"
      id={1}
      mutationMode="pessimistic"
      redirect={false}
      transform={transformFormValues}
      queryOptions={SETTINGS_QUERY_OPTIONS}
      mutationOptions={{
        onSuccess: (data: any) => {
          updateConfiguration(data.config);
          queryClient.setQueryData(["configuration"], data.config);
          notify("crm.settings.saved");
        },
        onError: () => {
          notify("crm.settings.save_error", {
            type: "error",
          });
        },
      }}
    >
      <SettingsForm />
    </EditBase>
  );
};

const SettingsForm = () => {
  const config = useConfigurationContext();
  const store = useStoreContext();
  const { record, isPending, isFetching, isPaused, error, save } =
    useEditContext<{
      id: number;
      config?: Partial<ConfigurationContextValue>;
    }>();

  const isConfigReady =
    !isPending && !isFetching && !isPaused && !error && Boolean(record);

  const effectiveConfig = useMemo(() => {
    if (!isConfigReady || !record) {
      return config;
    }
    const serverConfig =
      record.config && typeof record.config === "object" ? record.config : {};
    const cached = store.getItem<Partial<ConfigurationContextValue>>(
      CONFIGURATION_STORE_KEY,
    );
    const resolved = resolveConfiguration(cached, serverConfig);
    return resolved ? { ...defaultConfiguration, ...resolved } : config;
  }, [config, isConfigReady, record, store]);

  const defaultValues = useMemo(
    () => ({
      title: effectiveConfig.title,
      lightModeLogo: { src: effectiveConfig.lightModeLogo },
      darkModeLogo: { src: effectiveConfig.darkModeLogo },
      currency: effectiveConfig.currency,
      companySectors: effectiveConfig.companySectors,
      dealCategories: effectiveConfig.dealCategories,
      taskTypes: effectiveConfig.taskTypes,
      dealStages: effectiveConfig.dealStages,
      dealPipelineStatuses: effectiveConfig.dealPipelineStatuses,
      noteStatuses: effectiveConfig.noteStatuses,
    }),
    [effectiveConfig],
  );

  const handleSubmit = useCallback(
    (values: Record<string, any>) => {
      if (!isConfigReady || !save) {
        return;
      }
      return save(values);
    },
    [isConfigReady, save],
  );

  return (
    <Form
      record={SETTINGS_FORM_RECORD}
      defaultValues={defaultValues}
      resetOptions={SETTINGS_FORM_RESET_OPTIONS}
      onSubmit={handleSubmit}
    >
      <SettingsFormFields isConfigReady={isConfigReady} />
    </Form>
  );
};

const SettingsFormFields = ({ isConfigReady }: { isConfigReady: boolean }) => {
  const translate = useTranslate();
  const currencyChoices = useMemo(() => getCurrencyChoices(), []);
  const {
    reset,
    formState: { isSubmitting },
  } = useFormContext();

  const stageDisplayName = translate("crm.settings.validation.entities.stages");
  const categoryDisplayName = translate(
    "crm.settings.validation.entities.categories",
  );

  const { data: deals } = useGetList("deals", {
    pagination: { page: 1, perPage: 1000 },
  });

  const validateDealStages = useCallback(
    (stages: { value: string; label: string }[] | undefined) =>
      validateItemsInUse(stages, deals, "stage", stageDisplayName, {
        duplicate: (displayName, duplicates) =>
          translate("crm.settings.validation.duplicate", {
            display_name: displayName,
            items: duplicates.join(", "),
          }),
        inUse: (displayName, inUse) =>
          translate("crm.settings.validation.in_use", {
            display_name: displayName,
            items: inUse.join(", "),
          }),
        validating: translate("crm.settings.validation.validating"),
      }),
    [deals, stageDisplayName, translate],
  );

  const validateDealCategories = useCallback(
    (categories: { value: string; label: string }[] | undefined) =>
      validateItemsInUse(categories, deals, "categories", categoryDisplayName, {
        duplicate: (displayName, duplicates) =>
          translate("crm.settings.validation.duplicate", {
            display_name: displayName,
            items: duplicates.join(", "),
          }),
        inUse: (displayName, inUse) =>
          translate("crm.settings.validation.in_use", {
            display_name: displayName,
            items: inUse.join(", "),
          }),
        validating: translate("crm.settings.validation.validating"),
      }),
    [categoryDisplayName, deals, translate],
  );

  return (
    <FormCard
      className="overflow-clip"
      footer={
        <FormSaveBar
          className="sticky bottom-0"
          start={
            <Button
              type="button"
              variant="ghost"
              onClick={() =>
                reset(
                  {
                    ...defaultConfiguration,
                    lightModeLogo: {
                      src: defaultConfiguration.lightModeLogo,
                    },
                    darkModeLogo: { src: defaultConfiguration.darkModeLogo },
                  },
                  { keepDirtyValues: false },
                )
              }
            >
              <RotateCcw />
              {translate("crm.settings.reset_defaults")}
            </Button>
          }
        >
          <Button
            type="button"
            variant="secondary"
            onClick={() => window.history.back()}
          >
            {translate("ra.action.cancel")}
          </Button>
          <SaveButton
            disabled={!isConfigReady}
            label={isSubmitting ? "crm.settings.saving" : "ra.action.save"}
          />
        </FormSaveBar>
      }
    >
      <FormSection
        id="branding"
        title={translate("crm.settings.sections.branding")}
      >
        <TextInput source="title" label="crm.settings.app_title" />
        <div className="flex flex-wrap gap-8">
          <LogoInput
            source="lightModeLogo"
            label="crm.settings.light_mode_logo"
            background="#f5f5f5"
          />
          <LogoInput
            source="darkModeLogo"
            label="crm.settings.dark_mode_logo"
            background="#1a1a1a"
          />
        </div>
      </FormSection>

      <FormSection
        id="companies"
        title={translate("resources.companies.name", { smart_count: 2 })}
      >
        <SettingsListInput
          source="companySectors"
          label="crm.settings.companies.sectors"
        />
      </FormSection>

      <FormSection
        id="deals"
        title={translate("resources.deals.name", { smart_count: 2 })}
      >
        <SelectInput
          source="currency"
          label="crm.settings.deals.currency"
          choices={currencyChoices}
          className={HIDE_CLEAR_BUTTON}
        />
        <SettingsListInput
          source="dealStages"
          label="crm.settings.deals.stages"
          validate={validateDealStages}
          isReorderable
        />
        <PipelineStatusesInput />
        <SettingsListInput
          source="dealCategories"
          label="crm.settings.deals.categories"
          validate={validateDealCategories}
        />
      </FormSection>

      <FormSection
        id="notes"
        title={translate("resources.notes.name", { smart_count: 2 })}
      >
        <SettingsListInput
          source="noteStatuses"
          label="crm.settings.notes.statuses"
          extraInput={<ColorInput key="color" source="color" />}
        />
      </FormSection>

      <FormSection
        id="tasks"
        title={translate("resources.tasks.name", { smart_count: 2 })}
      >
        <SettingsListInput
          source="taskTypes"
          label="crm.settings.tasks.types"
        />
      </FormSection>

      <SettingsTags />
    </FormCard>
  );
};

const LogoInput = ({
  source,
  label,
  background,
}: {
  source: string;
  label: string;
  background: string;
}) => {
  const translate = useTranslate();
  return (
    <div className="flex flex-col items-center gap-1.5">
      <p className="text-sm leading-[1.45] font-medium">{translate(label)}</p>
      <ImageEditorField
        source={source}
        width={100}
        height={100}
        linkPosition="bottom"
        backgroundImageColor={background}
      />
    </div>
  );
};

const PipelineStatusesInput = () => {
  const translate = useTranslate();
  const { watch, setValue } = useFormContext();
  const stages: ListItem[] | undefined = watch("dealStages");
  const selected: string[] = watch("dealPipelineStatuses") ?? [];

  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm leading-[1.45] font-medium">
        {translate("crm.settings.deals.pipeline_statuses")}
      </p>
      <p className="text-sm leading-[1.45] text-muted-foreground">
        {translate("crm.settings.deals.pipeline_help")}
      </p>
      <div className="flex flex-wrap gap-2">
        {stages?.map((stage, index) => {
          const stageValue = getItemValue(stage);
          const isSelected = selected.includes(stageValue);
          return (
            <Button
              key={index}
              type="button"
              variant={isSelected ? "default" : "secondary"}
              disabled={!stageValue}
              onClick={() =>
                setValue(
                  "dealPipelineStatuses",
                  isSelected
                    ? selected.filter((value) => value !== stageValue)
                    : [...selected, stageValue],
                )
              }
            >
              {stage.label || stage.value}
            </Button>
          );
        })}
      </div>
    </div>
  );
};

/** A minimal color picker input compatible with ra-core's useInput. */
const ColorInput = ({ source }: { source: string }) => {
  const { field } = useInput({ source });
  return (
    <input
      type="color"
      {...field}
      value={field.value || "#000000"}
      className="size-10 shrink-0 cursor-pointer appearance-none rounded-lg border border-input bg-card p-1 [&::-webkit-color-swatch-wrapper]:cursor-pointer [&::-webkit-color-swatch-wrapper]:p-0 [&::-webkit-color-swatch]:cursor-pointer [&::-webkit-color-swatch]:rounded-sm [&::-webkit-color-swatch]:border-none [&::-moz-color-swatch]:cursor-pointer [&::-moz-color-swatch]:rounded-sm [&::-moz-color-swatch]:border-none"
    />
  );
};
