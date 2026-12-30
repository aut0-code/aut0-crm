import type { MessageSchema } from "./types";

const en = {
  title: "Contacts",
} as const;

const fr = {
  title: "Contacts",
} satisfies MessageSchema<typeof en>;

export const contactsMessages = { en, fr };
