import type { MessageSchema } from "./types";

const en = {
  outcomes: {
    spoke: "Spoke with them",
    left_message: "Left a message",
    no_answer: "No answer",
    wrong_number: "Wrong number",
    went_well: "Went well",
    no_decision: "No decision",
    did_not_show: "Did not show",
  },
  composer: {
    tabs: {
      note: "Note",
      call: "Log a call",
      text: "Log a text",
    },
    direction: "Direction",
    directions: {
      call: { outbound: "I called", inbound: "They called" },
      text: { outbound: "I texted", inbound: "They texted" },
      meeting: { outbound: "I set it up", inbound: "They set it up" },
    },
    outcome: "Outcome",
    no_outcome: "None",
    when: "When",
    what_happened: "What happened",
    follow_up: {
      add: "Add a follow-up",
      text: "Follow-up",
      suggestion: "Follow up with %{name}",
      due_date: "Due date",
    },
    save: { call: "Save call", text: "Save text" },
    saved: {
      call: "Call saved",
      text: "Text saved",
      meeting: "Meeting saved",
    },
    problems: {
      no_contact: "Choose a contact.",
      blank: "Write what happened.",
      sensitive: "Not saved: leave out patient, claim and account details.",
      no_time: {
        call: "Choose when the call was.",
        text: "Choose when the text was sent.",
        meeting: "Choose when the meeting was.",
      },
      future: "Not saved: the time cannot be in the future.",
      follow_up_blank: "Write what to follow up on.",
      follow_up_due_date: "Choose when the follow-up is due.",
      conflict: {
        call: "This call is already in the timeline with its earlier details. Save again only to log another call.",
        text: "This text is already in the timeline with its earlier details. Save again only to log another text.",
        meeting:
          "This meeting is already in the timeline with its earlier details. Save again only to log another meeting.",
      },
      failed: {
        call: "The call could not be saved. Try again.",
        text: "The text could not be saved. Try again.",
        meeting: "The meeting could not be saved. Try again.",
      },
    },
  },
  sheet: {
    title: "Log activity",
    channel: "Activity type",
    channels: { call: "Call", text: "Text", meeting: "Meeting" },
    how_did_it_go: "How did it go?",
    privacy_hint: "Leave out patient, claim and account details.",
    next_step: "Next step",
    next_steps: {
      tomorrow: "Tomorrow",
      in_3_days: "In 3 days",
      next_week: "Next week",
    },
    choose_contact: "Choose a contact",
    change_contact: "Change contact",
    search_contacts: "Search contacts",
    no_contacts: "No contact found.",
    contact_load_error: "The contact could not be loaded.",
    contacts_load_error: "The contacts could not be loaded.",
  },
} as const;

const fr = {
  outcomes: {
    spoke: "Personne jointe",
    left_message: "Message laissé",
    no_answer: "Pas de réponse",
    wrong_number: "Mauvais numéro",
    went_well: "S'est bien passé",
    no_decision: "Pas de décision",
    did_not_show: "Absence au rendez-vous",
  },
  composer: {
    tabs: {
      note: "Note",
      call: "Consigner un appel",
      text: "Consigner un SMS",
    },
    direction: "Sens",
    directions: {
      call: { outbound: "J'ai appelé", inbound: "Appel reçu" },
      text: { outbound: "J'ai envoyé un SMS", inbound: "SMS reçu" },
      meeting: {
        outbound: "À mon initiative",
        inbound: "À l'initiative du contact",
      },
    },
    outcome: "Résultat",
    no_outcome: "Aucun",
    when: "Quand",
    what_happened: "Ce qui s'est passé",
    follow_up: {
      add: "Ajouter un suivi",
      text: "Suivi",
      suggestion: "Faire le suivi avec %{name}",
      due_date: "Échéance",
    },
    save: { call: "Enregistrer l'appel", text: "Enregistrer le SMS" },
    saved: {
      call: "Appel enregistré",
      text: "SMS enregistré",
      meeting: "Rendez-vous enregistré",
    },
    problems: {
      no_contact: "Choisissez un contact.",
      blank: "Écrivez ce qui s'est passé.",
      sensitive:
        "Non enregistré : retirez les informations sur les patients, les dossiers et les comptes.",
      no_time: {
        call: "Choisissez la date et l'heure de l'appel.",
        text: "Choisissez la date et l'heure du SMS.",
        meeting: "Choisissez la date et l'heure du rendez-vous.",
      },
      future: "Non enregistré : l'heure ne peut pas être dans le futur.",
      follow_up_blank: "Écrivez l'objet du suivi.",
      follow_up_due_date: "Choisissez l'échéance du suivi.",
      conflict: {
        call: "Cet appel figure déjà dans l'historique avec ses premières informations. Enregistrez à nouveau seulement pour consigner un autre appel.",
        text: "Ce SMS figure déjà dans l'historique avec ses premières informations. Enregistrez à nouveau seulement pour consigner un autre SMS.",
        meeting:
          "Ce rendez-vous figure déjà dans l'historique avec ses premières informations. Enregistrez à nouveau seulement pour consigner un autre rendez-vous.",
      },
      failed: {
        call: "L'appel n'a pas pu être enregistré. Réessayez.",
        text: "Le SMS n'a pas pu être enregistré. Réessayez.",
        meeting: "Le rendez-vous n'a pas pu être enregistré. Réessayez.",
      },
    },
  },
  sheet: {
    title: "Consigner une activité",
    channel: "Type d'activité",
    channels: { call: "Appel", text: "SMS", meeting: "Rendez-vous" },
    how_did_it_go: "Comment ça s'est passé ?",
    privacy_hint:
      "N'indiquez aucune information sur les patients, les dossiers et les comptes.",
    next_step: "Prochaine étape",
    next_steps: {
      tomorrow: "Demain",
      in_3_days: "Dans 3 jours",
      next_week: "Dans une semaine",
    },
    choose_contact: "Choisir un contact",
    change_contact: "Changer de contact",
    search_contacts: "Rechercher des contacts",
    no_contacts: "Aucun contact trouvé.",
    contact_load_error: "Le contact n'a pas pu être chargé.",
    contacts_load_error: "Les contacts n'ont pas pu être chargés.",
  },
} satisfies MessageSchema<typeof en>;

export const activityMessages = { en, fr };
