import type { MessageSchema } from "./types";

const en = {
  title: "Today",
} as const;

const fr = {
  title: "Aujourd'hui",
} satisfies MessageSchema<typeof en>;

export const todayMessages = { en, fr };
