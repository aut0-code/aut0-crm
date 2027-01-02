import { useIsMutating } from "@tanstack/react-query";
import { X } from "lucide-react";
import { useGetOne, useTranslate, type Identifier } from "ra-core";
import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerTitle,
  DrawerVirtualKeyboardProvider,
} from "@/components/ui/drawer";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

import { MAX_VENDOR_TEXT_LENGTH } from "../companies/vendorFacts";
import { useContactLabel } from "../contacts/useContactLabel";
import { AlertBanner } from "../misc/redesign/AlertBanner";
import { CardLoadFailure } from "../misc/redesign/CardLoadStates";
import { ACTIVITY_OUTCOMES } from "../providers/commons/contactActivity";
import type { Contact, ManualActivityChannel } from "../types";
import { ActivityContact, ActivityContactPicker } from "./ActivityContactField";
import { DirectionField, Field, TimeField } from "./LogActivityFields";
import { createDraft, getDaysAhead } from "./logActivityModel";
import { LOG_ACTIVITY_MUTATION_KEY, useLogActivity } from "./useLogActivity";

const COPY = "crm.activity.sheet";
const COMPOSER_COPY = "crm.activity.composer";
const CHANNELS = ["call", "text", "meeting"] as const;
const NEXT_STEPS = [
  { value: "tomorrow", days: 1 },
  { value: "in_3_days", days: 3 },
  { value: "next_week", days: 7 },
] as const;

type NextStep = (typeof NEXT_STEPS)[number]["value"];

export const LogActivitySheet = ({
  open,
  onOpenChange,
  contact_id,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  contact_id?: Identifier;
}) => {
  const translate = useTranslate();
  const isSaving =
    useIsMutating({ mutationKey: LOG_ACTIVITY_MUTATION_KEY }) > 0;
  const [opening, setOpening] = useState({ count: 0, contactId: contact_id });
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setOpening({ count: opening.count + 1, contactId: contact_id });
  }

  return (
    <Drawer
      open={open}
      onOpenChange={(nextOpen, details) => {
        // A failed save must find the form, with what was typed, still there.
        if (isSaving) details.cancel();
        else onOpenChange(nextOpen);
      }}
    >
      <DrawerVirtualKeyboardProvider>
        <DrawerContent
          aria-describedby={undefined}
          className="h-dvh max-h-none bg-background pb-(--drawer-keyboard-inset) text-[15px] leading-[1.45] text-foreground data-[swipe-direction=down]:rounded-t-none data-[swipe-direction=down]:border-t-0"
        >
          <header className="flex h-16 shrink-0 items-center gap-2 bg-sidebar-gradient px-4 text-white">
            <DrawerClose
              disabled={isSaving}
              aria-label={translate("ra.action.close")}
              className="flex size-11 shrink-0 items-center justify-center rounded-lg outline-offset-2 outline-white focus-visible:outline-2"
            >
              <X aria-hidden size={21} strokeWidth={1.75} />
            </DrawerClose>
            <DrawerTitle className="text-[21px] font-semibold tracking-[-0.01em] text-white">
              {translate(`${COPY}.title`)}
            </DrawerTitle>
          </header>
          <LogActivitySheetForm
            key={opening.count}
            contactId={opening.contactId}
            onSaved={() => onOpenChange(false)}
          />
        </DrawerContent>
      </DrawerVirtualKeyboardProvider>
    </Drawer>
  );
};

const LogActivitySheetForm = ({
  contactId,
  onSaved,
}: {
  contactId: Identifier | undefined;
  onSaved: () => void;
}) => {
  const translate = useTranslate();
  const getContactLabel = useContactLabel();
  const isContactPreset = contactId != null;
  const {
    data: presetContact,
    error: contactError,
    refetch,
  } = useGetOne<Contact>(
    "contacts",
    { id: contactId! },
    { enabled: isContactPreset },
  );
  const [pickedContact, setPickedContact] = useState<Contact>();
  const [channel, setChannel] = useState<ManualActivityChannel>("call");
  const [nextStep, setNextStep] = useState<NextStep | null>(null);
  const contact = isContactPreset ? presetContact : pickedContact;
  const {
    formRef,
    draft,
    followUpText,
    sentAt,
    isPending,
    field,
    message,
    handleChange,
    handleSubmit,
  } = useLogActivity({
    channel,
    contact: contact
      ? { id: contact.id, name: getContactLabel(contact) }
      : null,
    initialDraft: { ...createDraft(channel), outcome: null },
    onSaved,
  });
  const outcomes = ACTIVITY_OUTCOMES[channel];

  return (
    <form
      ref={formRef}
      noValidate
      onSubmit={handleSubmit}
      className="flex min-h-0 flex-1 flex-col"
    >
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain p-4 [&_label]:text-[15px]">
        {!isContactPreset ? (
          <ActivityContactPicker
            contact={contact}
            error={field === "contact" && message}
            isReadOnly={isPending}
            onChange={(chosen) => {
              setPickedContact(chosen);
              handleChange({});
            }}
          />
        ) : contact ? (
          <ActivityContact contact={contact} />
        ) : contactError ? (
          <CardLoadFailure
            message={translate(`${COPY}.contact_load_error`)}
            onRetry={refetch}
          />
        ) : (
          <p role="status" className="flex h-[42px] items-center">
            {translate("crm.common.loading")}
          </p>
        )}
        <PillGroup
          label={translate(`${COPY}.channel`)}
          isLabelHidden
          options={CHANNELS.map((value) => ({
            value,
            label: translate(`${COPY}.channels.${value}`),
          }))}
          value={channel}
          isDisabled={isPending}
          onChange={(chosen) => {
            if (chosen === channel) return;
            setChannel(chosen);
            handleChange({ outcome: null });
          }}
        />
        {outcomes.length > 0 && (
          <PillGroup
            label={translate(`${COPY}.how_did_it_go`)}
            options={outcomes.map((value) => ({
              value,
              label: translate(`crm.activity.outcomes.${value}`),
            }))}
            value={draft.outcome}
            isDisabled={isPending}
            onChange={(outcome) =>
              handleChange({
                outcome: outcome === draft.outcome ? null : outcome,
              })
            }
          />
        )}
        <div className="flex flex-wrap gap-3">
          <DirectionField
            channel={channel}
            className="flex-[1_1_130px]"
            value={draft.direction}
            isReadOnly={isPending}
            onChange={(direction) => handleChange({ direction })}
          />
          <TimeField
            className="min-w-[240px] flex-[1_1_240px]"
            chosenTime={draft.chosenTime}
            sentAt={sentAt}
            error={field === "time" && message}
            isReadOnly={isPending}
            onChange={(chosenTime) => handleChange({ chosenTime })}
          />
        </div>
        <Field
          label={translate(`${COMPOSER_COPY}.what_happened`)}
          error={field === "summary" && message}
          hint={translate(`${COPY}.privacy_hint`)}
        >
          {(control) => (
            <Textarea
              {...control}
              className="field-sizing-fixed h-[104px] shrink-0 resize-y text-base"
              maxLength={MAX_VENDOR_TEXT_LENGTH}
              value={draft.summary}
              readOnly={isPending}
              onChange={({ target }) => handleChange({ summary: target.value })}
            />
          )}
        </Field>
        <PillGroup
          label={translate(`${COPY}.next_step`)}
          options={NEXT_STEPS.map(({ value }) => ({
            value,
            label: translate(`${COPY}.next_steps.${value}`),
          }))}
          value={nextStep}
          isDisabled={isPending}
          onChange={(chosen) => {
            const step = NEXT_STEPS.find(
              ({ value }) => value === chosen && value !== nextStep,
            );
            setNextStep(step?.value ?? null);
            handleChange({
              hasFollowUp: step !== undefined,
              followUpDueDay: step ? getDaysAhead(step.days) : "",
            });
          }}
        />
        {draft.hasFollowUp && (
          <Field
            label={translate(`${COMPOSER_COPY}.follow_up.text`)}
            error={field === "followUpText" && message}
          >
            {(control) => (
              <Input
                {...control}
                maxLength={MAX_VENDOR_TEXT_LENGTH}
                value={followUpText}
                readOnly={isPending}
                onChange={({ target }) =>
                  handleChange({ editedFollowUpText: target.value })
                }
              />
            )}
          </Field>
        )}
      </div>
      <div className="flex shrink-0 flex-col gap-3 border-t bg-card px-4 pt-3 pb-[max(12px,env(safe-area-inset-bottom))]">
        {message && !field && <AlertBanner tone="error">{message}</AlertBanner>}
        <Button
          type="submit"
          className="h-12 w-full"
          disabled={isPending || (isContactPreset && !contact)}
          focusableWhenDisabled
        >
          {translate("ra.action.save")}
        </Button>
      </div>
    </form>
  );
};

const PillGroup = <T extends string>({
  label,
  isLabelHidden = false,
  options,
  value,
  isDisabled,
  onChange,
}: {
  label: string;
  isLabelHidden?: boolean;
  options: { value: T; label: string }[];
  value: T | null;
  isDisabled: boolean;
  onChange: (value: T) => void;
}) => {
  const labelId = useId();
  return (
    <div
      role="group"
      aria-labelledby={labelId}
      className="flex flex-col gap-[9px]"
    >
      <span
        id={labelId}
        className={cn("font-medium", isLabelHidden && "sr-only")}
      >
        {label}
      </span>
      <div className="flex flex-wrap gap-2">
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={option.value === value}
            disabled={isDisabled}
            onClick={() => onChange(option.value)}
            className={cn(
              "min-h-11 max-w-full rounded-full border px-[15px] text-[14.5px] leading-[normal] font-medium outline-offset-2 outline-ring focus-visible:outline-2",
              option.value === value
                ? "border-primary bg-primary text-primary-foreground"
                : "border-input bg-card text-foreground",
            )}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
};
