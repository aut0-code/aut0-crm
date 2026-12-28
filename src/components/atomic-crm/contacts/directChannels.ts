import { isSupabaseBackend } from "../companies/useAccountLinks";
import { isSameChannel } from "../providers/supabase/compose-draft";
import {
  fetchDirectChannels,
  type DirectChannel,
} from "../providers/supabase/prospect-list";
import type { Contact } from "../types";

const addDirectChannels = (
  contact: Contact,
  channels: DirectChannel[],
): Contact => {
  const emails = contact.email_jsonb ?? [];
  const phones = contact.phone_jsonb ?? [];
  const listed = [
    ...emails.map(({ email }) => ({ kind: "email" as const, value: email })),
    ...phones.map(({ number }) => ({ kind: "phone" as const, value: number })),
  ].filter(({ value }) => value);
  const unlisted = channels.filter(
    (channel) => !listed.some((other) => isSameChannel(other, channel)),
  );
  if (unlisted.length === 0) return contact;

  const valuesOf = (kind: DirectChannel["kind"]) =>
    unlisted.filter((channel) => channel.kind === kind);
  return {
    ...contact,
    email_jsonb: [
      ...emails,
      ...valuesOf("email").map(({ value }) => ({
        email: value,
        type: "Other" as const,
      })),
    ],
    phone_jsonb: [
      ...phones,
      ...valuesOf("phone").map(({ value }) => ({
        number: value,
        type: "Other" as const,
      })),
    ],
  };
};

/**
 * Lists the direct channels that the provider form saved outside the record with
 * the record's own, for an export. Shared channels belong to the practice.
 */
export const withDirectChannels = async (
  contacts: Contact[],
): Promise<Contact[]> => {
  if (!isSupabaseBackend()) return contacts;
  const channels = await fetchDirectChannels(contacts.map(({ id }) => id));
  return contacts.map((contact) =>
    addDirectChannels(
      contact,
      channels.filter(({ contact_id }) => contact_id === contact.id),
    ),
  );
};
