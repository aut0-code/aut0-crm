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
    },
    direction: "Direction",
    directions: {
      outbound: "I called",
      inbound: "They called",
    },
    outcome: "Outcome",
    no_outcome: "None",
    when: "When",
    what_happened: "What happened",
    save_call: "Save call",
    saved_call: "Call saved",
    problems: {
      blank: "Write what happened.",
      sensitive: "Not saved: leave out patient, claim and account details.",
      no_time: "Choose when the call was.",
      future: "Not saved: the time cannot be in the future.",
      conflict:
        "This call is already in the timeline with its earlier details. Save again only to log another call.",
      failed: "The call could not be saved. Try again.",
    },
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
    },
    direction: "Sens",
    directions: {
      outbound: "J'ai appelé",
      inbound: "Appel reçu",
    },
    outcome: "Résultat",
    no_outcome: "Aucun",
    when: "Quand",
    what_happened: "Ce qui s'est passé",
    save_call: "Enregistrer l'appel",
    saved_call: "Appel enregistré",
    problems: {
      blank: "Écrivez ce qui s'est passé.",
      sensitive:
        "Non enregistré : retirez les informations sur les patients, les dossiers et les comptes.",
      no_time: "Choisissez la date et l'heure de l'appel.",
      future: "Non enregistré : l'heure ne peut pas être dans le futur.",
      conflict:
        "Cet appel figure déjà dans l'historique avec ses premières informations. Enregistrez à nouveau seulement pour consigner un autre appel.",
      failed: "L'appel n'a pas pu être enregistré. Réessayez.",
    },
  },
} satisfies MessageSchema<typeof en>;

export const activityMessages = { en, fr };
