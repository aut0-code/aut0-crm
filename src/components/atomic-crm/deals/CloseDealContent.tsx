import { maxLength, useLocaleState, useTranslate } from "ra-core";
import type { ComponentProps } from "react";
import type { FieldValues } from "react-hook-form";

import { TextInput } from "@/components/admin/text-input";

import { formatDayText, parseDayText } from "../misc/redesign/formatDateLabel";
import { validateRequired } from "../misc/validateRequired";
import type { DealStageMove } from "../providers/supabase/deal-pipeline";
import { DealActionContent } from "./DealDialog";
import { getToday } from "./dealUtils";

const MAX_EVIDENCE_LENGTH = 500;

const validateNotBlank = (value: string) =>
  value.trim() ? undefined : "ra.validation.required";

const validateEvidence = [
  validateRequired,
  validateNotBlank,
  maxLength(MAX_EVIDENCE_LENGTH),
];

const validateDayText = (locale: string) => (value: string) => {
  const day = parseDayText(value, locale);
  if (!day) return "resources.deals.stage_actions.invalid_date";
  return day > getToday()
    ? "resources.deals.stage_actions.future_date"
    : undefined;
};

const WonInputs = ({ locale }: { locale: string }) => {
  const translate = useTranslate();
  return (
    <>
      <TextInput
        source="signed_on"
        label="resources.deals.stage_actions.signature_date"
        validate={[validateRequired, validateNotBlank, validateDayText(locale)]}
        helperText={false}
      />
      <TextInput
        source="signature_evidence"
        placeholder={translate(
          "resources.deals.stage_actions.evidence_placeholder",
        )}
        multiline
        inputClassName="h-20 resize-y"
        validate={validateEvidence}
        helperText={false}
      />
    </>
  );
};

const LostInputs = () => {
  const translate = useTranslate();
  return (
    <TextInput
      source="lost_reason"
      placeholder={translate(
        "resources.deals.stage_actions.reason_placeholder",
      )}
      multiline
      inputClassName="h-[122px] resize-y"
      validate={validateEvidence}
      helperText={false}
    />
  );
};

type CloseDealContentProps = Omit<
  ComponentProps<typeof DealActionContent>,
  "title" | "submitLabel" | "record" | "onSubmit" | "children"
> & {
  stage: "won" | "lost";
  openedAt: Date;
  onSubmit: (move: DealStageMove) => void;
};

export const CloseDealContent = ({
  stage,
  openedAt,
  onSubmit,
  ...props
}: CloseDealContentProps) => {
  const translate = useTranslate();
  const [locale = "en"] = useLocaleState();
  const isWon = stage === "won";
  const valuesAtOpen = isWon
    ? { signed_on: formatDayText(openedAt, locale) }
    : {};
  const title = translate(`resources.deals.stage_actions.mark_${stage}`);
  const submit = ({ signed_on, ...values }: FieldValues) =>
    onSubmit({
      ...values,
      stage,
      ...(isWon && { signed_on: parseDayText(signed_on, locale) }),
    });

  return (
    <DealActionContent
      data-region={`mark-${stage}`}
      title={title}
      submitLabel={title}
      record={valuesAtOpen}
      onSubmit={submit}
      {...props}
    >
      {isWon ? <WonInputs locale={locale} /> : <LostInputs />}
    </DealActionContent>
  );
};
