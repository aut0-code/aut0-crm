import {
  useLocaleState,
  useNotify,
  useRefresh,
  useTranslate,
  useUpdate,
} from "ra-core";
import {
  useId,
  useRef,
  useState,
  type AriaAttributes,
  type FormEvent,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

import { AlertBanner } from "../misc/redesign/AlertBanner";
import type { Company, VendorType } from "../types";
import { useRecordedVendorName } from "./companyWording";
import { FreeTextSelect } from "./FreeTextSelect";
import {
  getCompanyVendorSaveErrorKey,
  hasVendorChanges,
  MAX_VENDOR_TEXT_LENGTH,
  toVendorDialogDraft,
  toVendorDialogPayload,
  vendorTypeChoices,
  type VendorChoice,
  type VendorDialogDraft,
} from "./vendorFacts";
import { VendorSuggestInput } from "./VendorSuggestInput";
import {
  findRefusedVendorFields,
  type VendorTextField,
} from "./vendorTextRule";

export const CurrentVendorDialog = ({
  company,
  isOpen,
  onOpenChange,
  savedFocusRef,
}: {
  company: Company;
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
  savedFocusRef: RefObject<HTMLElement | null>;
}) => {
  const notify = useNotify();
  const refresh = useRefresh();
  const formRef = useRef<HTMLFormElement>(null);
  const [update, { error, isPending, isSuccess, reset }] = useUpdate<Company>(
    "companies",
    undefined,
    {
      mutationMode: "pessimistic",
      // Offline, a save must fail now: a paused one would hold the dialog open.
      networkMode: "always",
      onSuccess: () => {
        onOpenChange(false);
        notify("crm.companies.vendor.dialog.saved", { type: "info" });
        refresh();
      },
      onError: (error) => {
        if (!formRef.current) {
          notify(getCompanyVendorSaveErrorKey(error), { type: "error" });
        }
      },
    },
  );

  const handleOpenChange = (open: boolean) => {
    if (isPending) return;
    reset();
    onOpenChange(open);
  };

  const handleSave = (draft: VendorDialogDraft, recorded: Company) => {
    if (!hasVendorChanges(draft, recorded)) {
      handleOpenChange(false);
      return;
    }
    update("companies", {
      id: recorded.id,
      data: toVendorDialogPayload(draft, recorded),
      previousData: recorded,
    });
  };

  return (
    <Dialog open={isOpen} onOpenChange={handleOpenChange}>
      <DialogContent
        showCloseButton={false}
        finalFocus={() => (isSuccess ? savedFocusRef.current : true)}
        className="block rounded-[14px] border-0 bg-transparent p-0 shadow-none sm:max-w-[720px]"
      >
        <CurrentVendorDialogPanel
          ref={formRef}
          company={company}
          errorKey={error ? getCompanyVendorSaveErrorKey(error) : undefined}
          isSaving={isPending}
          onCancel={() => handleOpenChange(false)}
          onRefuse={reset}
          onSave={handleSave}
        />
      </DialogContent>
    </Dialog>
  );
};

export const CurrentVendorDialogPanel = ({
  ref,
  company,
  errorKey,
  isSaving = false,
  onCancel,
  onRefuse,
  onSave,
}: {
  ref?: Ref<HTMLFormElement>;
  company: Company;
  errorKey?: string;
  isSaving?: boolean;
  onCancel: () => void;
  onRefuse?: () => void;
  onSave: (draft: VendorDialogDraft, recorded: Company) => void;
}) => {
  const translate = useTranslate();
  // The company can be refetched while the dialog is open, but the draft cannot.
  const [recorded] = useState(company);
  const recordedName = useRecordedVendorName(recorded);
  const [draft, setDraft] = useState(() => toVendorDialogDraft(recorded));
  const [refusedFields, setRefusedFields] = useState<VendorTextField[]>([]);
  const refusal = translate("crm.companies.vendor.dialog.text_refused");
  const errorOf = (field: VendorTextField) =>
    refusedFields.includes(field) ? refusal : undefined;

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSaving) return;
    const refused = findRefusedVendorFields(
      toVendorDialogPayload(draft, recorded),
    );
    if (refused.length === 0) {
      onSave(draft, recorded);
      return;
    }
    const form = event.currentTarget;
    flushSync(() => {
      setRefusedFields(refused);
      onRefuse?.();
    });
    form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  };

  const handleChoiceChange = (choice: VendorChoice) => {
    setDraft({ ...draft, choice });
    setRefusedFields(
      choice.kind === "outside_vendor"
        ? refusedFields.filter((field) => field !== "vendor")
        : [],
    );
  };

  const handleFieldsChange = (changes: Partial<VendorDialogDraft>) => {
    setDraft({ ...draft, ...changes });
    setRefusedFields(refusedFields.filter((field) => !(field in changes)));
  };

  return (
    <form
      ref={ref}
      data-region="add-who-a-provider-uses-today"
      noValidate
      onSubmit={handleSubmit}
      className="flex max-h-[calc(100dvh-2rem)] flex-col gap-4 overflow-y-auto rounded-[14px] border bg-card p-6 text-[15px] leading-[1.45] text-card-foreground shadow-lifted"
    >
      <DialogTitle>{translate("resources.companies.vendor.title")}</DialogTitle>
      <Field
        label={translate("crm.companies.vendor.dialog.vendor")}
        error={errorOf("vendor")}
      >
        {(control) => (
          <VendorSuggestInput
            {...control}
            choice={draft.choice}
            linkedName={recordedName}
            isReadOnly={isSaving}
            onChange={handleChoiceChange}
          />
        )}
      </Field>
      {draft.choice.kind === "outside_vendor" && (
        <OutsideVendorFields
          company={recorded}
          draft={draft}
          errorOf={errorOf}
          isReadOnly={isSaving}
          onChange={handleFieldsChange}
        />
      )}
      {errorKey && (
        <AlertBanner tone="error">{translate(errorKey)}</AlertBanner>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          type="button"
          variant="secondary"
          size="lg"
          disabled={isSaving}
          focusableWhenDisabled
          onClick={onCancel}
        >
          {translate("ra.action.cancel")}
        </Button>
        <Button
          type="submit"
          size="lg"
          disabled={isSaving}
          focusableWhenDisabled
        >
          {translate("ra.action.save")}
        </Button>
      </div>
    </form>
  );
};

const OutsideVendorFields = ({
  company,
  draft,
  errorOf,
  isReadOnly,
  onChange,
}: {
  company: Company;
  draft: VendorDialogDraft;
  errorOf: (field: VendorTextField) => string | undefined;
  isReadOnly: boolean;
  onChange: (changes: Partial<VendorDialogDraft>) => void;
}) => {
  const translate = useTranslate();
  const learnedOnLabel = useLearnedOnLabel(company);
  const typeItems = vendorTypeChoices.map(({ id, name }) => ({
    value: id,
    label: translate(name),
  }));

  return (
    <>
      <div className="flex flex-wrap gap-4">
        <Field label={translate("crm.companies.vendor.dialog.type")} isHalf>
          {({ id }) => (
            <Select
              items={typeItems}
              value={draft.type || null}
              readOnly={isReadOnly}
              onValueChange={(type) =>
                onChange({ type: (type ?? "") as VendorType | "" })
              }
            >
              <SelectTrigger id={id} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {typeItems.map(({ value, label }) => (
                  <SelectItem key={value} value={value}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </Field>
        <Field
          label={translate("resources.companies.fields.vendor_handles")}
          error={errorOf("handles")}
          isHalf
        >
          {(control) => (
            <FreeTextSelect
              {...control}
              value={draft.handles}
              suggestions={["billing", "nsa_disputes", "both"].map((key) =>
                translate(`crm.companies.vendor.dialog.handles.${key}`),
              )}
              maxLength={MAX_VENDOR_TEXT_LENGTH}
              isReadOnly={isReadOnly}
              onChange={(handles) => onChange({ handles })}
            />
          )}
        </Field>
      </div>
      <Field
        label={translate("resources.companies.fields.vendor_known")}
        error={errorOf("known")}
      >
        {(control) => (
          <Textarea
            {...control}
            className="field-sizing-fixed h-20 resize-y"
            maxLength={MAX_VENDOR_TEXT_LENGTH}
            value={draft.known}
            readOnly={isReadOnly}
            onChange={(event) => onChange({ known: event.target.value })}
          />
        )}
      </Field>
      <div className="flex flex-wrap gap-4">
        <Field
          label={translate("resources.companies.fields.vendor_source")}
          error={errorOf("source")}
          isHalf
        >
          {(control) => (
            <FreeTextSelect
              {...control}
              value={draft.source}
              suggestions={["call", "email", "meeting", "website"].map((key) =>
                translate(`crm.companies.vendor.dialog.source.${key}`),
              )}
              maxLength={MAX_VENDOR_TEXT_LENGTH}
              isReadOnly={isReadOnly}
              onChange={(source) => onChange({ source })}
            />
          )}
        </Field>
        <Field label={translate("crm.companies.vendor.dialog.date")} isHalf>
          {({ id }) => <Input id={id} readOnly value={learnedOnLabel} />}
        </Field>
      </div>
    </>
  );
};

/** The database dates a new vendor with its own day, which is in UTC. */
const useLearnedOnLabel = ({
  vendor_arrangement,
  vendor_learned_on,
}: Company) => {
  const [locale = "en"] = useLocaleState();
  const recordedOn =
    vendor_arrangement === "outside_vendor" ? vendor_learned_on : null;
  const day = recordedOn ?? new Date().toISOString().slice(0, 10);
  // Without a time, the date would be read as UTC and could show the day before.
  return new Date(`${day}T00:00:00`).toLocaleDateString(locale, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
};

type FieldControl = { id: string } & Pick<
  AriaAttributes,
  "aria-invalid" | "aria-describedby"
>;

const Field = ({
  label,
  error,
  isHalf = false,
  children,
}: {
  label: string;
  error?: string;
  isHalf?: boolean;
  children: (control: FieldControl) => ReactNode;
}) => {
  const id = useId();
  const errorId = useId();
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col gap-1.5",
        isHalf && "flex-[1_1_160px]",
      )}
    >
      <Label htmlFor={id}>{label}</Label>
      {children({
        id,
        ...(error && { "aria-invalid": true, "aria-describedby": errorId }),
      })}
      {error && (
        <p id={errorId} className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
};
