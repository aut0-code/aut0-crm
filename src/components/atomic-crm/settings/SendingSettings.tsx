import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { startOfToday } from "date-fns/startOfToday";
import { Mail, RotateCcw } from "lucide-react";
import { Form, maxLength, useLocaleState, useTranslate } from "ra-core";
import { useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import type { FieldValues } from "react-hook-form";

import { BooleanInput } from "@/components/admin/boolean-input";
import { NumberInput } from "@/components/admin/number-input";
import { SelectInput } from "@/components/admin/select-input";
import { TextInput } from "@/components/admin/text-input";
import { Button } from "@/components/ui/button";

import {
  isSupabaseBackend,
  useRejectExpiredSession,
} from "../companies/useAccountLinks";
import { AlertBanner } from "../misc/redesign/AlertBanner";
import { FormRow } from "../misc/redesign/FormSection";
import { ListSkeleton } from "../misc/redesign/ListSkeleton";
import {
  fetchCampaignSending,
  getCampaignSendingErrorKey,
  saveCampaignSending,
  type CampaignSending,
  type CampaignSendingForm,
} from "../providers/supabase/campaign-sending";
import {
  CONNECTIONS_QUERY_KEY,
  PRIVATE_QUERY_OPTIONS,
} from "./GoogleConnections";
import { SettingsCard } from "./SettingsCard";

const SENDING_QUERY_KEY = [...CONNECTIONS_QUERY_KEY, "campaign-sending"];

const MAX_DAILY_LIMIT = 200;
const START_HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const END_HOURS = START_HOURS.map((hour) => hour + 1);

const VALIDATE_ADDRESS = maxLength(300);
const validateEndHour = (endHour: number, { startHour }: FieldValues) =>
  endHour > startHour ? undefined : "crm.campaign_sending.validation.end_hour";
const validateDailyLimit = (limit: number | null) =>
  Number.isInteger(limit) && limit! >= 1 && limit! <= MAX_DAILY_LIMIT
    ? undefined
    : "crm.campaign_sending.validation.daily_limit";

const useTranslateSending = () => {
  const translate = useTranslate();
  return (key: string, options?: Record<string, unknown>) =>
    translate(`crm.campaign_sending.${key}`, options);
};

const useFormatHour = () => {
  const [locale = "en"] = useLocaleState();
  const { format } = new Intl.DateTimeFormat(locale, {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
  });
  return (hour: number) => format(Date.UTC(2000, 0, 1, hour));
};

export const SendingSettings = () =>
  isSupabaseBackend() ? <CampaignSendingCard /> : null;

const CampaignSendingCard = () => {
  const translate = useTranslateSending();
  const translateMessage = useTranslate();
  const rejectExpiredSession = useRejectExpiredSession();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const editRef = useRef<HTMLButtonElement>(null);
  const [edited, setEdited] = useState<CampaignSending | null>(null);
  const {
    data: sending,
    error,
    isPending,
    refetch,
  } = useQuery({
    ...PRIVATE_QUERY_OPTIONS,
    queryKey: SENDING_QUERY_KEY,
    queryFn: () =>
      fetchCampaignSending(startOfToday()).catch(rejectExpiredSession),
  });

  const closeForm = () => {
    flushSync(() => setEdited(null));
    (editRef.current ?? headingRef.current)?.focus();
  };

  return (
    <SettingsCard
      title={translate("title")}
      headingRef={headingRef}
      action={
        sending?.canEdit &&
        !edited && (
          <Button
            ref={editRef}
            type="button"
            variant="link"
            className="-my-1 -mr-3.5"
            onClick={() => setEdited(sending)}
          >
            {translateMessage("ra.action.edit")}
          </Button>
        )
      }
    >
      {error && (
        <AlertBanner
          tone="error"
          action={
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                headingRef.current?.focus();
                refetch();
              }}
            >
              <RotateCcw />
              {translateMessage("crm.common.retry")}
            </Button>
          }
        >
          {translate("errors.load")}
        </AlertBanner>
      )}
      {isPending && <ListSkeleton aria-label={translate("loading")} />}
      {edited ? (
        <SendingForm saved={edited} onClose={closeForm} />
      ) : (
        sending && <SendingSummary sending={sending} />
      )}
    </SettingsCard>
  );
};

const SendingSummary = ({ sending }: { sending: CampaignSending }) => {
  const translate = useTranslateSending();
  const formatHour = useFormatHour();
  const { defaultInbox, postalAddress, startHour, endHour, isWeekdaysOnly } =
    sending;

  return (
    <div>
      <div className="flex items-center gap-3 border-b pb-3">
        <span
          aria-hidden
          className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-chip-blue-border bg-chip-blue-bg text-chip-blue-fg"
        >
          <Mail className="size-[17px] stroke-[1.75]" />
        </span>
        <div className="min-w-0 flex-1 wrap-anywhere">
          <p className="font-medium">
            {defaultInbox?.accountEmail ?? translate("no_inbox")}
          </p>
          <p className="text-[13.5px] text-muted-foreground">
            {translate(defaultInbox ? "default_inbox" : "no_inbox_hint")}
          </p>
        </div>
        {defaultInbox && (
          <span className="shrink-0 text-[13px] text-muted-foreground">
            {translate("sent_today", {
              sent: defaultInbox.sentToday,
              limit: defaultInbox.dailyLimit,
            })}
          </span>
        )}
      </div>
      <dl className="mt-2 flex flex-col">
        <SummaryRow label={translate("hours")}>
          {translate("hours_range", {
            start: formatHour(startHour),
            end: formatHour(endHour),
            days: translate(isWeekdaysOnly ? "weekdays" : "every_day"),
          })}
        </SummaryRow>
        <SummaryRow label={translate("unsubscribe_line")}>
          <p>{translate("unsubscribe_on")}</p>
          <p className="text-[13px] text-muted-foreground">
            {translate("unsubscribe_hint")}
          </p>
        </SummaryRow>
        <SummaryRow label={translate("postal_address")}>
          {postalAddress ?? translate("not_set")}
        </SummaryRow>
      </dl>
    </div>
  );
};

const SummaryRow = ({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) => (
  <div className="flex justify-between gap-4 border-b py-[9px] last:border-b-0 last:pb-0">
    <dt className="shrink-0 text-sm leading-[1.45] text-muted-foreground">
      {label}
    </dt>
    <dd className="min-w-0 text-right wrap-anywhere whitespace-pre-line">
      {children}
    </dd>
  </div>
);

const SendingForm = ({
  saved,
  onClose,
}: {
  saved: CampaignSending;
  onClose: () => void;
}) => {
  const translate = useTranslateSending();
  const translateMessage = useTranslate();
  const formatHour = useFormatHour();
  const queryClient = useQueryClient();
  const rejectExpiredSession = useRejectExpiredSession();
  const { error, isPending, mutate } = useMutation({
    mutationFn: (form: CampaignSendingForm) =>
      saveCampaignSending(saved, form).catch(rejectExpiredSession),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: SENDING_QUERY_KEY });
      onClose();
    },
  });
  const inbox = saved.defaultInbox;
  const toChoices = (hours: number[]) =>
    hours.map((hour) => ({ id: hour, name: formatHour(hour) }));

  return (
    <Form
      noValidate
      className="flex flex-col gap-4"
      defaultValues={{ ...saved, dailyLimit: inbox?.dailyLimit }}
      onSubmit={(values: FieldValues) => mutate(values as CampaignSendingForm)}
    >
      <TextInput
        source="postalAddress"
        label="crm.campaign_sending.postal_address"
        validate={VALIDATE_ADDRESS}
        helperText={false}
        multiline
        autoFocus
      />
      <FormRow className="items-start">
        <SelectInput
          source="startHour"
          label="crm.campaign_sending.start_hour"
          choices={toChoices(START_HOURS)}
          translateChoice={false}
          clearable={false}
          helperText={false}
          className="flex-1"
        />
        <SelectInput
          source="endHour"
          label="crm.campaign_sending.end_hour"
          choices={toChoices(END_HOURS)}
          translateChoice={false}
          clearable={false}
          validate={validateEndHour}
          helperText={false}
          className="flex-1"
        />
      </FormRow>
      <BooleanInput
        source="isWeekdaysOnly"
        label="crm.campaign_sending.weekdays_only"
        helperText={false}
      />
      {inbox && (
        <NumberInput
          source="dailyLimit"
          label="crm.campaign_sending.daily_limit"
          min={1}
          max={MAX_DAILY_LIMIT}
          validate={validateDailyLimit}
          helperText={translate("daily_limit_hint", {
            account: inbox.accountEmail,
            max: MAX_DAILY_LIMIT,
          })}
          className="wrap-anywhere"
        />
      )}
      {error && (
        <p role="alert" className="text-sm leading-[1.45] text-destructive">
          {translateMessage(getCampaignSendingErrorKey(error))}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={isPending} focusableWhenDisabled>
          {translateMessage("ra.action.save")}
        </Button>
        <Button
          type="button"
          variant="secondary"
          disabled={isPending}
          focusableWhenDisabled
          onClick={onClose}
        >
          {translateMessage("ra.action.cancel")}
        </Button>
      </div>
    </Form>
  );
};
