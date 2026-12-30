import type { MessageSchema } from "./types";

const en = {
  more: "More",
  date: {
    yesterday: "Yesterday",
    yesterday_inline: "yesterday",
  },
} as const;

const fr = {
  more: "Plus",
  date: {
    yesterday: "Hier",
    yesterday_inline: "hier",
  },
} satisfies MessageSchema<typeof en>;

export const layoutMessages = { en, fr };
