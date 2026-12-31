import type { MessageSchema } from "./types";

const en = {
  title: "Companies",
  load_error: "Companies could not be loaded.",
} as const;

const fr = {
  title: "Entreprises",
  load_error: "Impossible de charger les entreprises.",
} satisfies MessageSchema<typeof en>;

export const companiesMessages = { en, fr };
