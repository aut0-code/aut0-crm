import type { MessageSchema } from "./types";

const en = {
  title: "Contacts",
  unnamed: "Contact #%{id}",
  side: {
    title: "Filter contacts",
    label: "Contacts tools",
    any_practice: "Any practice",
    any_specialty: "Any specialty",
    last_activity: "Last activity",
    follow_ups: "Follow-ups",
    has_open_follow_ups: "Has open follow-ups",
  },
} as const;

const fr = {
  title: "Contacts",
  unnamed: "Contact n° %{id}",
  side: {
    title: "Filtrer les contacts",
    label: "Outils des contacts",
    any_practice: "Tous les cabinets",
    any_specialty: "Toutes les spécialités",
    last_activity: "Dernière activité",
    follow_ups: "Relances",
    has_open_follow_ups: "Avec relances en cours",
  },
} satisfies MessageSchema<typeof en>;

export const contactsMessages = { en, fr };
