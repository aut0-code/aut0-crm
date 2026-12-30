import type { MessageSchema } from "./types";

const en = {
  title: "Companies",
} as const;

const fr = {
  title: "Entreprises",
} satisfies MessageSchema<typeof en>;

export const companiesMessages = { en, fr };
