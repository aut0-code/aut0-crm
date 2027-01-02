import { HttpError } from "ra-core";

import { getSupabaseClient } from "./supabase";

export type CampaignSending = {
  postalAddress: string | null;
  startHour: number;
  endHour: number;
  isWeekdaysOnly: boolean;
  canEdit: boolean;
  defaultInbox: {
    accountId: string;
    accountEmail: string;
    dailyLimit: number;
    sentToday: number;
  } | null;
};

export type CampaignSendingForm = Pick<
  CampaignSending,
  "postalAddress" | "startHour" | "endHour" | "isWeekdaysOnly"
> & { dailyLimit?: number };

type CampaignSendingRow = {
  postal_address: string | null;
  sending_start_hour: number;
  sending_end_hour: number;
  weekdays_only: boolean;
  can_edit: boolean;
  default_inbox: {
    account_id: string;
    account_email: string;
    daily_limit: number;
    sent_today: number;
  } | null;
};

export const fetchCampaignSending = async (
  dayStart: Date,
): Promise<CampaignSending> => {
  const { data, error, status } = await getSupabaseClient().rpc(
    "get_campaign_sending",
    { p_day_start: dayStart.toISOString() },
  );
  if (error) throw new HttpError(error.message, status, error);
  const settings = data as CampaignSendingRow;
  const inbox = settings.default_inbox;
  return {
    postalAddress: settings.postal_address,
    startHour: settings.sending_start_hour,
    endHour: settings.sending_end_hour,
    isWeekdaysOnly: settings.weekdays_only,
    canEdit: settings.can_edit,
    defaultInbox: inbox && {
      accountId: inbox.account_id,
      accountEmail: inbox.account_email,
      dailyLimit: inbox.daily_limit,
      sentToday: inbox.sent_today,
    },
  };
};

const getChangedSettings = (
  saved: CampaignSending,
  form: CampaignSendingForm,
) => {
  const postalAddress = form.postalAddress?.trim() || null;
  const haveHoursChanged =
    form.startHour !== saved.startHour || form.endHour !== saved.endHour;
  const inbox = saved.defaultInbox;
  return {
    ...(postalAddress !== saved.postalAddress && {
      postal_address: postalAddress,
    }),
    ...(haveHoursChanged && {
      sending_start_hour: form.startHour,
      sending_end_hour: form.endHour,
    }),
    ...(form.isWeekdaysOnly !== saved.isWeekdaysOnly && {
      weekdays_only: form.isWeekdaysOnly,
    }),
    ...(inbox &&
      form.dailyLimit !== inbox.dailyLimit && {
        account_id: inbox.accountId,
        daily_limit: form.dailyLimit,
      }),
  };
};

export const saveCampaignSending = async (
  saved: CampaignSending,
  form: CampaignSendingForm,
): Promise<void> => {
  const { error, status } = await getSupabaseClient().rpc(
    "save_campaign_sending",
    { p_settings: getChangedSettings(saved, form) },
  );
  if (error) throw new HttpError(error.message, status, error);
};

const SAVE_ERROR_KEYS: Record<string, string> = {
  crm_campaign_sending_forbidden: "forbidden",
  crm_campaign_invalid: "invalid",
  crm_campaign_account_invalid: "inbox",
};

export const getCampaignSendingErrorKey = (error: unknown): string => {
  const hint = error instanceof HttpError ? error.body?.hint : undefined;
  return `crm.campaign_sending.errors.${SAVE_ERROR_KEYS[hint] ?? "save"}`;
};
