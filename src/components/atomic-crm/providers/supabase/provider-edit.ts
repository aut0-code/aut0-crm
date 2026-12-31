import type { PostgrestError } from "@supabase/supabase-js";
import isEqual from "lodash/isEqual";
import {
  HttpError,
  type CreateParams,
  type GetOneParams,
  type GetOneResult,
  type Identifier,
  type UpdateParams,
} from "ra-core";

import type { Contact, ProspectOutreachChannel } from "../../types";
import { getSupabaseClient } from "./supabase";

export type ProviderChannelDraft = ProspectOutreachChannel & {
  /** `shared` adds the channel to a linked practice, not to the provider. */
  scope: "direct" | "shared";
  /** Practice of a shared channel. Defaults to the provider's own company. */
  company_id?: Identifier | null;
};

export type ProviderChannel = ProviderChannelDraft & { is_eligible: boolean };

export type ProviderRecord = Contact & {
  provider_revision: string;
  provider_channels: ProviderChannel[];
};

export const EDITABLE_FIELDS = [
  "first_name",
  "last_name",
  "gender",
  "title",
  "company_id",
  "avatar",
  "linkedin_url",
  "background",
  "has_newsletter",
  "sales_id",
] as const satisfies (keyof Contact)[];

export type EditableField = (typeof EDITABLE_FIELDS)[number];

const isEditableField = (field: string) =>
  EDITABLE_FIELDS.some((editable) => editable === field);

const MAX_EMAIL_LENGTH = 254;
const MAX_PHONE_LENGTH = 40;
const PHONE_DIGITS = { min: 7, max: 20 };

const SAVE_FAILED = "The provider could not be saved. Try again.";
const SAVE_ERRORS: Record<string, string> = {
  crm_provider_conflict:
    "This provider changed after you opened it, so nothing was saved. Check the latest values, then save again.",
  crm_channel_invalid:
    "Enter a valid email address or a phone number of 7 to 20 digits.",
  crm_channel_company_required:
    "Link the provider to the practice before you add its shared channel.",
  crm_provider_not_found:
    "This provider was not found, or you cannot access it.",
  "42501": "You do not have permission to save this provider.",
};

export const isValidChannel = ({
  kind,
  value,
}: Pick<ProviderChannelDraft, "kind" | "value">) => {
  const text = value.trim();
  if (kind === "email") {
    return text.length <= MAX_EMAIL_LENGTH && /^[^\s@]+@[^\s@]+$/.test(text);
  }
  const digits = text.replace(/\D/g, "").length;
  return (
    value.length <= MAX_PHONE_LENGTH &&
    /^[\d\s()+.-]+$/.test(text) &&
    digits >= PHONE_DIGITS.min &&
    digits <= PHONE_DIGITS.max
  );
};

const toSaveError = (error: PostgrestError, status: number) => {
  const message =
    SAVE_ERRORS[error.hint] ?? SAVE_ERRORS[error.code] ?? SAVE_FAILED;
  return new HttpError(
    message,
    status,
    error.hint === "crm_provider_conflict"
      ? // ra-core sets `errors` on the form, where ProviderConflictAlert reads it.
        { ...error, errors: { root: { serverError: message } } }
      : error,
  );
};

const assertValidChannels = (channels: ProviderChannelDraft[] = []) => {
  if (channels.every(isValidChannel)) return;
  throw new HttpError(SAVE_ERRORS.crm_channel_invalid, 400, {
    hint: "crm_channel_invalid",
  });
};

const saveProviderEdit = async (
  { channels_to_add = [], ...data }: Record<string, any>,
  target?: { id: Identifier; expected_revision: string },
) => {
  assertValidChannels(channels_to_add);
  const fields = Object.fromEntries(
    Object.entries(data).filter(([field]) => isEditableField(field)),
  );
  const {
    data: rows,
    error,
    status,
  } = await getSupabaseClient().rpc("save_provider_edit", {
    p_payload: { ...fields, ...target, channels_to_add },
  });
  if (error) throw toSaveError(error, status);
  const [{ id, revision }] = rows;
  return { data: { ...data, id, provider_revision: revision } };
};

export const createProvider = ({ data }: CreateParams): Promise<any> =>
  saveProviderEdit(data);

const saveTagsIfCurrent = async ({
  id,
  data,
}: Pick<UpdateParams, "id" | "data">) => {
  const revision = await getSupabaseClient().rpc("get_provider_revision", {
    p_contact_id: id,
  });
  if (revision.error) throw toSaveError(revision.error, revision.status);
  if (revision.data !== data.provider_revision) return;

  const { error, status } = await getSupabaseClient()
    .from("contacts")
    .update({ tags: data.tags })
    .eq("id", id);
  if (error) throw toSaveError(error, status);
};

/** Refused when `data.provider_revision` is no longer the current revision. */
export const updateProvider = async ({
  id,
  data,
  previousData,
}: UpdateParams): Promise<any> => {
  assertValidChannels(data.channels_to_add);
  if (data.tags && !isEqual(data.tags, previousData?.tags ?? [])) {
    await saveTagsIfCurrent({ id, data });
  }
  return saveProviderEdit(data, {
    id,
    expected_revision: data.provider_revision,
  });
};

const assertRead = (error: PostgrestError | null, status: number) => {
  if (error) throw new HttpError("Failed to load the provider", status, error);
};

/** Reads a contact with the revision that `updateProvider` needs and its channels. */
export const getProvider = async (
  getContact: (params: GetOneParams) => Promise<GetOneResult>,
  params: GetOneParams,
): Promise<GetOneResult> => {
  // First, so that a change during the reads below refuses the save instead of being overwritten.
  const revision = await getSupabaseClient().rpc("get_provider_revision", {
    p_contact_id: params.id,
  });
  assertRead(revision.error, revision.status);

  const [contact, channels] = await Promise.all([
    getContact(params),
    getSupabaseClient()
      .from("contact_outreach_eligibility")
      .select("scope, company_id, kind, value, is_eligible")
      .eq("contact_id", params.id)
      .order("scope")
      .order("company_id")
      .order("kind")
      .order("value"),
  ]);
  assertRead(channels.error, channels.status);
  return {
    data: {
      ...contact.data,
      provider_revision: revision.data,
      provider_channels: (channels.data ?? []) as ProviderChannel[],
    },
  };
};
