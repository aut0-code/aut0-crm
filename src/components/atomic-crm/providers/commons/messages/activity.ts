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
} satisfies MessageSchema<typeof en>;

export const activityMessages = { en, fr };
