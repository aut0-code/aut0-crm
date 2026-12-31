import type { MessageSchema } from "./types";

const en = {
  title: "Deals",
  list: {
    summary: "%{count}, %{open}",
    open: "%{smart_count} still open",
    new: "New deal",
    all: "All deals",
    mine: "My deals",
    archived: {
      trigger: "Archived deals",
      empty_title: "No archived deals",
      empty_description: "Deals you archive are listed here.",
      load_error: "Archived deals could not be loaded.",
    },
  },
  sheet: {
    more_actions: "More deal actions",
    close: "Close deal",
    fee: "%{percent}% of wins",
    term_years: "%{smart_count} year contract",
    term_months: "%{smart_count} month contract",
    loading: "Loading deal",
    load_error: "This deal could not be loaded.",
    not_found_title: "Deal not found",
    not_found_description: "It may have been deleted or merged.",
  },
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
  list: {
    summary: "%{count}, %{open}",
    open: "%{smart_count} encore ouverte |||| %{smart_count} encore ouvertes",
    new: "Nouvelle affaire",
    all: "Toutes les affaires",
    mine: "Mes affaires",
    archived: {
      trigger: "Affaires archivées",
      empty_title: "Aucune affaire archivée",
      empty_description: "Les affaires que vous archivez apparaissent ici.",
      load_error: "Impossible de charger les affaires archivées.",
    },
  },
  sheet: {
    more_actions: "Plus d'actions sur l'affaire",
    close: "Fermer l'affaire",
    fee: "%{percent} % des gains",
    term_years:
      "Contrat de %{smart_count} an |||| Contrat de %{smart_count} ans",
    term_months: "Contrat de %{smart_count} mois",
    loading: "Chargement de l'affaire",
    load_error: "Impossible de charger cette affaire.",
    not_found_title: "Affaire introuvable",
    not_found_description: "Elle a peut-être été supprimée ou fusionnée.",
  },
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
