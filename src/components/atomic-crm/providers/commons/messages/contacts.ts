import type { MessageSchema } from "./types";

const en = {
  title: "Contacts",
  unnamed: "Contact #%{id}",
} as const;

const fr = {
  title: "Contacts",
  unnamed: "Contact n° %{id}",
} satisfies MessageSchema<typeof en>;

export const contactsMessages = { en, fr };
