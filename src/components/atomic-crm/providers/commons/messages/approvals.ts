import type { MessageSchema } from "./types";

const en = {
  title: "Approvals",
} as const;

const fr = {
  title: "Approbations",
} satisfies MessageSchema<typeof en>;

export const approvalsMessages = { en, fr };
