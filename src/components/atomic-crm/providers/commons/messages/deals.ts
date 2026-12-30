import type { MessageSchema } from "./types";

const en = {
  title: "Deals",
} as const;

const fr = {
  title: "Affaires",
} satisfies MessageSchema<typeof en>;

export const dealsMessages = { en, fr };
