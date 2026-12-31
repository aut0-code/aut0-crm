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
  header: {
    call: "Call",
    add_follow_up: "Add follow-up",
    more_actions: "More contact actions",
  },
  note_composer: {
    status: "Status: %{status}",
    attach_file: "Attach a file",
    save: "Save note",
  },
  table: {
    name: "Name",
    practice: "Practice",
    reach: "Reach",
    status: "Status",
    follow_ups: "Follow-ups",
    last_activity: "Last activity",
    next_step: "Next step",
    select_all: "Select all contacts",
    select_one: "Select %{name}",
    no_follow_ups: "None",
    no_next_step: "Unavailable",
    channel_status: {
      direct: "Direct",
      shared: "Shared office",
      blocked: "Do not contact",
      none: "No channel",
    },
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
  header: {
    call: "Appeler",
    add_follow_up: "Ajouter une relance",
    more_actions: "Autres actions du contact",
  },
  note_composer: {
    status: "Statut : %{status}",
    attach_file: "Joindre un fichier",
    save: "Enregistrer la note",
  },
  table: {
    name: "Nom",
    practice: "Cabinet",
    reach: "Accès",
    status: "Statut",
    follow_ups: "Relances",
    last_activity: "Dernière activité",
    next_step: "Prochaine étape",
    select_all: "Sélectionner tous les contacts",
    select_one: "Sélectionner %{name}",
    no_follow_ups: "Aucune",
    no_next_step: "Indisponible",
    channel_status: {
      direct: "Direct",
      shared: "Cabinet partagé",
      blocked: "Ne pas contacter",
      none: "Aucun canal",
    },
  },
} satisfies MessageSchema<typeof en>;

export const contactsMessages = { en, fr };
