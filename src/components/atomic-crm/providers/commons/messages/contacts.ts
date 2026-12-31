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
  timeline: {
    title: "Timeline",
    filter_label: "Filter the timeline",
    filters: {
      all: "All",
      note: "Notes",
      outreach: "Outreach",
    },
    actions: {
      replied_by_email: "replied by email",
      sent_email: "sent an email",
      replied_by_text: "replied by text",
      sent_text: "sent a text",
      called: "called",
      met: "had a meeting",
      added_note: "added a note",
      prepared_draft: "prepared a draft",
      added_deal: "added the deal %{deal}",
      added_unnamed_deal: "added a deal",
    },
    someone: "Someone",
    show_more: "Show more",
    more_note_actions: "More note actions",
    open_source: "Open the original",
    loading: "Loading the timeline",
    load_error: "The timeline could not be loaded.",
    empty: "No activity yet",
    empty_description:
      "Notes, emails, calls, drafts and deals with this contact appear here.",
    no_match: "No entries match this filter",
    no_match_description: "Show all entries to see more activity.",
    show_all: "Show all",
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
  timeline: {
    title: "Chronologie",
    filter_label: "Filtrer la chronologie",
    filters: {
      all: "Tout",
      note: "Notes",
      outreach: "Prospection",
    },
    actions: {
      replied_by_email: "a répondu par e-mail",
      sent_email: "a envoyé un e-mail",
      replied_by_text: "a répondu par SMS",
      sent_text: "a envoyé un SMS",
      called: "a appelé",
      met: "a eu un rendez-vous",
      added_note: "a ajouté une note",
      prepared_draft: "a préparé un brouillon",
      added_deal: "a ajouté l'affaire %{deal}",
      added_unnamed_deal: "a ajouté une affaire",
    },
    someone: "Quelqu'un",
    show_more: "Afficher plus",
    more_note_actions: "Autres actions de la note",
    open_source: "Ouvrir l'original",
    loading: "Chargement de la chronologie",
    load_error: "La chronologie n'a pas pu être chargée.",
    empty: "Aucune activité pour le moment",
    empty_description:
      "Les notes, e-mails, appels, brouillons et affaires de ce contact apparaissent ici.",
    no_match: "Aucune entrée ne correspond à ce filtre",
    no_match_description:
      "Affichez toutes les entrées pour voir plus d'activité.",
    show_all: "Tout afficher",
  },
} satisfies MessageSchema<typeof en>;

export const contactsMessages = { en, fr };
