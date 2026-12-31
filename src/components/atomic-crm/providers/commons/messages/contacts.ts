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
  details: {
    loading: "Loading details",
    load_error: "Some details could not be loaded.",
    practice_location: "Practice location",
    more_deals: "and %{smart_count} more |||| and %{smart_count} more",
    first_seen: "First seen",
    edit_tags: "Edit tags: %{tags}",
    remove_tag: "Remove %{tag}",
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
  details: {
    loading: "Chargement des détails",
    load_error: "Certains détails n'ont pas pu être chargés.",
    practice_location: "Lieu du cabinet",
    more_deals: "et %{smart_count} autre |||| et %{smart_count} autres",
    first_seen: "Vu pour la première fois",
    edit_tags: "Modifier les étiquettes : %{tags}",
    remove_tag: "Retirer %{tag}",
  },
} satisfies MessageSchema<typeof en>;

export const contactsMessages = { en, fr };
