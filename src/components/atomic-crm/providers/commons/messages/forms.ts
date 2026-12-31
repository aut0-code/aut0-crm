import type { MessageSchema } from "./types";

const en = {
  edit_contact: "Edit contact",
  new_contact: "New contact",
} as const;

const fr = {
  edit_contact: "Modifier le contact",
  new_contact: "Nouveau contact",
} satisfies MessageSchema<typeof en>;

export const formsMessages = { en, fr };
