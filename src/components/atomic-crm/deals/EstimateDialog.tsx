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
  type FormEvent,
  type Ref,
  type RefObject,
} from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

import { AlertBanner } from "../misc/redesign/AlertBanner";
import { getDealSaveErrorKey } from "../providers/supabase/deal-pipeline";
import { useConfigurationContext } from "../root/ConfigurationContext";
import type { Deal } from "../types";
import { formatEstimate } from "./dealBoard";
import {
  computeYearlyEstimate,
  ESTIMATE_INPUTS,
  getDealEstimate,
  type EstimateInputs,
} from "./dealUtils";
import {
  formatEstimateInput,
  parseEstimateInput,
  type ParsedEstimateInput,
} from "./estimateInput";

type Source = keyof EstimateInputs;

const mapInputs = <Value,>(getValue: (source: Source) => Value) =>
  Object.fromEntries(
    ESTIMATE_INPUTS.map((source) => [source, getValue(source)]),
  ) as Record<Source, Value>;

const getCurrencySymbol = (currency: string, locale: string) =>
  new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
    currencyDisplay: "narrowSymbol",
  })
    .formatToParts(0)
    .find(({ type }) => type === "currency")?.value ?? currency;

export const EstimateDialog = ({
  deal,
  isOpen,
  onOpenChange,
  savedFocusRef,
}: {
  deal: Deal;
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
  savedFocusRef: RefObject<HTMLElement | null>;
}) => {
  const notify = useNotify();
  const refresh = useRefresh();
  const formRef = useRef<HTMLFormElement>(null);
  const [update, { error, isPending, isSuccess, reset }] = useUpdate<Deal>(
    "deals",
    undefined,
    {
      mutationMode: "pessimistic",
      // Offline, a save must fail now: a paused one would hold the dialog open.
      networkMode: "always",
      onSuccess: () => {
        onOpenChange(false);
        notify("resources.deals.updated", { type: "info" });
        refresh();
      },
      onError: (error) => {
        if (!formRef.current) {
          notify(getDealSaveErrorKey(error), { type: "error" });
        }
      },
    },
  );

  // A save closes the dialog, so the edit it closes must be the one it saved.
  const handleOpenChange = (open: boolean) => {
    if (isPending) return;
    reset();
    onOpenChange(open);
  };

  return (
    <Dialog open={isOpen} onOpenChange={handleOpenChange}>
      <DialogContent
        showCloseButton={false}
        finalFocus={() => (isSuccess ? savedFocusRef.current : true)}
        className="block rounded-[14px] border-0 bg-transparent p-0 shadow-none sm:max-w-[720px]"
      >
        <EstimateDialogPanel
          ref={formRef}
          deal={deal}
          errorKey={error ? getDealSaveErrorKey(error) : undefined}
          isSaving={isPending}
          onCancel={() => handleOpenChange(false)}
          onSave={(data) =>
            update("deals", { id: deal.id, data, previousData: deal })
          }
        />
      </DialogContent>
    </Dialog>
  );
};

export const EstimateDialogPanel = ({
  ref,
  deal,
  errorKey,
  isSaving = false,
  onCancel,
  onSave,
}: {
  ref?: Ref<HTMLFormElement>;
  deal: Deal;
  errorKey?: string;
  isSaving?: boolean;
  onCancel: () => void;
  onSave: (data: Partial<Deal>) => void;
}) => {
  const translate = useTranslate();
  const [locale = "en"] = useLocaleState();
  const { currency } = useConfigurationContext();
  const [texts, setTexts] = useState(() =>
    mapInputs((source) => formatEstimateInput(deal[source], locale)),
  );
  const [touched, setTouched] = useState<Partial<Record<Source, boolean>>>({});
  const [isConfirmingRemoval, setIsConfirmingRemoval] = useState(false);

  const parsed = mapInputs((source) =>
    parseEstimateInput(texts[source], locale, source),
  );
  const inputs = mapInputs((source) => parsed[source].value);
  const estimate = computeYearlyEstimate(inputs);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSaving) return;

    const invalid = ESTIMATE_INPUTS.find((source) => parsed[source].error);
    if (invalid) {
      setTouched(mapInputs(() => true));
      event.currentTarget
        .querySelector<HTMLElement>(`[name="${invalid}"]`)
        ?.focus();
      return;
    }

    const isRemoval =
      ESTIMATE_INPUTS.every((source) => inputs[source] === null) &&
      getDealEstimate(deal) !== null;
    if (isRemoval && !isConfirmingRemoval) {
      setIsConfirmingRemoval(true);
      return;
    }
    onSave(isRemoval ? { ...inputs, amount: null } : inputs);
  };

  return (
    <form
      ref={ref}
      data-region="edit-estimate-on-a-deal"
      noValidate
      onSubmit={handleSubmit}
      className="flex max-h-[calc(100dvh-2rem)] flex-col gap-4 overflow-y-auto rounded-[14px] border bg-card p-6 text-[15px] leading-[1.45] text-card-foreground shadow-lifted"
    >
      <DialogTitle>{translate("crm.deals.sheet.estimate.title")}</DialogTitle>
      <DialogDescription className="text-[15px] leading-[1.45] text-foreground-soft">
        {translate("crm.deals.sheet.estimate.dialog.description")}
      </DialogDescription>
      <div className="flex flex-wrap gap-4">
        {ESTIMATE_INPUTS.map((source) => (
          <EstimateField
            key={source}
            source={source}
            label={translate(`crm.deals.sheet.estimate.dialog.${source}`, {
              currency: getCurrencySymbol(currency, locale),
            })}
            text={texts[source]}
            error={touched[source] ? parsed[source].error : undefined}
            isReadOnly={isSaving}
            onBlur={() => setTouched({ ...touched, [source]: true })}
            onChange={(text) => {
              setTexts({ ...texts, [source]: text });
              setIsConfirmingRemoval(false);
            }}
          />
        ))}
      </div>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 rounded-[10px] bg-muted px-4 py-3.5">
        <span>{translate("crm.deals.sheet.estimate.title")}</span>
        <span role="status" className="text-xl leading-[1.45] font-semibold">
          {estimate === null
            ? translate("crm.deals.sheet.estimate.dialog.not_enough")
            : translate("crm.deals.sheet.estimate.yearly", {
                amount: formatEstimate(estimate, currency, locale),
              })}
        </span>
      </div>
      {isConfirmingRemoval && (
        <AlertBanner tone="warning">
          {translate("crm.deals.sheet.estimate.dialog.confirm_remove")}
        </AlertBanner>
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
          variant={isConfirmingRemoval ? "destructive" : "default"}
          disabled={isSaving}
          focusableWhenDisabled
        >
          {translate(
            `crm.deals.sheet.estimate.dialog.${isConfirmingRemoval ? "remove" : "save"}`,
          )}
        </Button>
      </div>
    </form>
  );
};

const EstimateField = ({
  source,
  label,
  text,
  error,
  isReadOnly,
  onBlur,
  onChange,
}: {
  source: Source;
  label: string;
  text: string;
  error: ParsedEstimateInput["error"];
  isReadOnly: boolean;
  onBlur: () => void;
  onChange: (text: string) => void;
}) => {
  const translate = useTranslate();
  const id = useId();
  const errorId = useId();
  return (
    <div className="flex min-w-0 flex-[1_1_160px] flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        name={source}
        type="text"
        inputMode={source.endsWith("_percent") ? "decimal" : "numeric"}
        autoComplete="off"
        value={text}
        readOnly={isReadOnly}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        onBlur={onBlur}
        onChange={(event) => onChange(event.target.value)}
      />
      {error && (
        <p id={errorId} className="text-sm text-destructive">
          {translate(error.key, error.options)}
        </p>
      )}
    </div>
  );
};
