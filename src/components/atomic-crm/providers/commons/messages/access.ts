import type { MessageSchema } from "./types";

const en = {
  sign_in_title: "Welcome back",
} as const;

const fr = {
  sign_in_title: "Bon retour parmi nous",
} satisfies MessageSchema<typeof en>;

export const accessMessages = { en, fr };
