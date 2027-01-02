import { useTranslate, type Identifier } from "ra-core";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

import { MAX_VENDOR_TEXT_LENGTH } from "../companies/vendorFacts";
import { AlertBanner } from "../misc/redesign/AlertBanner";
import { ACTIVITY_OUTCOMES } from "../providers/commons/contactActivity";
import {
  ChoiceField,
  DirectionField,
  Field,
  TimeField,
} from "./LogActivityFields";
import { createDraft, getDaysAhead } from "./logActivityModel";
import { useLogActivity } from "./useLogActivity";

const COPY = "crm.activity.composer";

export const LogActivityForm = ({
  channel,
  contactId,
  contactName,
}: {
  channel: "call" | "text";
  contactId: Identifier;
  contactName: string;
}) => {
  const translate = useTranslate();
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
    contact: { id: contactId, name: contactName },
    initialDraft: createDraft(channel),
  });

  const outcomeItems = [
    { value: null, label: translate(`${COPY}.no_outcome`) },
    ...ACTIVITY_OUTCOMES.call.map((value) => ({
      value,
      label: translate(`crm.activity.outcomes.${value}`),
    })),
  ];

  return (
    <form
      ref={formRef}
      noValidate
      onSubmit={handleSubmit}
      className="flex flex-col gap-3.5"
    >
      <div className="flex flex-wrap gap-3.5">
        <DirectionField
          channel={channel}
          className="flex-[1_1_130px]"
          value={draft.direction}
          isReadOnly={isPending}
          onChange={(direction) => handleChange({ direction })}
        />
        {channel === "call" && (
          <ChoiceField
            label={translate(`${COPY}.outcome`)}
            className="flex-[1_1_160px]"
            items={outcomeItems}
            value={draft.outcome}
            isReadOnly={isPending}
            onChange={(outcome) => handleChange({ outcome })}
          />
        )}
        <TimeField
          className="min-w-[210px] flex-[1_1_150px]"
          chosenTime={draft.chosenTime}
          sentAt={sentAt}
          error={field === "time" && message}
          isReadOnly={isPending}
          onChange={(chosenTime) => handleChange({ chosenTime })}
        />
      </div>
      <Field
        label={translate(`${COPY}.what_happened`)}
        error={field === "summary" && message}
      >
        {(control) => (
          <Textarea
            {...control}
            className="field-sizing-fixed h-16 min-h-16 resize-y"
            maxLength={MAX_VENDOR_TEXT_LENGTH}
            value={draft.summary}
            readOnly={isPending}
            onChange={({ target }) => handleChange({ summary: target.value })}
          />
        )}
      </Field>
      {message && !field && <AlertBanner tone="error">{message}</AlertBanner>}
      <div className="flex flex-wrap items-center gap-3.5">
        <label className="flex cursor-pointer items-center gap-2.5 text-[14.5px]">
          <input
            type="checkbox"
            checked={draft.hasFollowUp}
            disabled={isPending}
            onChange={({ target }) =>
              handleChange({
                hasFollowUp: target.checked,
                followUpDueDay: draft.followUpDueDay || getDaysAhead(1),
              })
            }
            className="size-[18px] shrink-0 cursor-pointer accent-brand focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring dark:scheme-dark"
          />
          {translate(`${COPY}.follow_up.add`)}
        </label>
        {draft.hasFollowUp && (
          <div className="flex basis-full flex-wrap gap-3.5">
            <Field
              label={translate(`${COPY}.follow_up.text`)}
              className="flex-[2_1_260px]"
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
            <Field
              label={translate(`${COPY}.follow_up.due_date`)}
              className="flex-[1_1_150px]"
              error={field === "followUpDueDay" && message}
            >
              {(control) => (
                <Input
                  {...control}
                  type="date"
                  value={draft.followUpDueDay}
                  readOnly={isPending}
                  onChange={({ target }) =>
                    handleChange({ followUpDueDay: target.value })
                  }
                />
              )}
            </Field>
          </div>
        )}
        <Button
          type="submit"
          className="ml-auto"
          disabled={isPending}
          focusableWhenDisabled
        >
          {translate(`${COPY}.save.${channel}`)}
        </Button>
      </div>
    </form>
  );
};
