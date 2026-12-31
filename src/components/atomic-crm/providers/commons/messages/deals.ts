import type { MessageSchema } from "./types";

const en = {
  title: "Deals",
  card: {
    fee: "%{fee}% of wins",
    fee_not_set: "Fee not set",
    estimate: "Est. %{amount} a year",
    no_estimate: "No estimate yet",
    signed: "Signed %{date}",
    next_onboarding: "Next: onboarding",
    waiting_first_use: "Onboarded, waiting for first use",
    in_use_since: "In use since %{date}",
    progress: "Progress: %{step}, step %{current} of %{total}",
    steps: {
      initial: "Initial",
      in_discussion: "In discussion",
      won: "Won",
      onboarded: "Onboarded",
      first_use: "First use",
    },
  },
  column: {
    estimate_from: "Est. %{amount} a year from %{counted}",
    not_counted: "No longer counted",
  },
} as const;

const fr = {
  title: "Affaires",
  card: {
    fee: "%{fee} % des dossiers gagnés",
    fee_not_set: "Honoraires non définis",
    estimate: "Est. %{amount} par an",
    no_estimate: "Pas encore d'estimation",
    signed: "Signée le %{date}",
    next_onboarding: "À suivre : intégration",
    waiting_first_use: "Intégrée, en attente de la première utilisation",
    in_use_since: "Utilisée depuis le %{date}",
    progress: "Progression : %{step}, étape %{current} sur %{total}",
    steps: {
      initial: "Initial",
      in_discussion: "En discussion",
      won: "Gagnée",
      onboarded: "Intégrée",
      first_use: "Première utilisation",
    },
  },
  column: {
    estimate_from: "Est. %{amount} par an sur %{counted}",
    not_counted: "Ne comptent plus",
  },
} satisfies MessageSchema<typeof en>;

export const dealsMessages = { en, fr };
