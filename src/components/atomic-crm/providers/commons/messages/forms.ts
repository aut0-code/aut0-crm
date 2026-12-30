import type { MessageSchema } from "./types";

const en = {
  edit_contact: "Edit contact",
} as const;

const fr = {
  edit_contact: "Modifier le contact",
} satisfies MessageSchema<typeof en>;

export const formsMessages = { en, fr };
