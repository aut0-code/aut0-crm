import type { MessageSchema } from "./types";

const en = {
  title: "Today",
  tools_label: "Today tools",
  recently_opened: "Recently opened",
  recently_opened_loading: "Loading recently opened contacts",
} as const;

const fr = {
  title: "Aujourd'hui",
  tools_label: "Outils d'Aujourd'hui",
  recently_opened: "Ouverts récemment",
  recently_opened_loading: "Chargement des contacts ouverts récemment",
} satisfies MessageSchema<typeof en>;

export const todayMessages = { en, fr };
