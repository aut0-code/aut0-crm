import type { MessageSchema } from "./types";

const en = {
  title: "Deals",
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
    add_participant: "Add",
    details: {
      title: "Details",
      fee: "Fee",
      fee_value: "%{percent}% of the cases we win",
      term: "Term",
      term_years:
        "%{smart_count} year, from signature |||| %{smart_count} years, from signature",
      term_months:
        "%{smart_count} month, from signature |||| %{smart_count} months, from signature",
      term_not_set: "Term not set",
      expected_closing: "Expected closing",
      up_against: "Up against",
      no_categories: "None",
      no_account_manager: "Not assigned",
    },
    estimate: {
      title: "Estimated fees",
      yearly: "About %{amount} a year",
      forecast: "Our forecast, not a contract value.",
      cases: "cases a month",
      win_rate: "expected win rate",
      average_award: "average award",
      fee: "our fee",
      missing:
        "Add cases a month, win rate and average award to see a yearly estimate.",
      add: "Add estimate",
      edit: "Edit estimate",
      dialog: {
        description: "A forecast for planning. It is not part of the contract.",
        cases_per_month: "Cases a month",
        win_rate_percent: "Expected win rate, %",
        average_award: "Average award, %{currency}",
        fee_percent: "Fee, % of wins",
        not_enough: "Not enough to estimate yet",
        save: "Save estimate",
        confirm_remove:
          "Remove the yearly estimate? This also clears the deal's fee.",
        remove: "Remove estimate",
      },
    },
    notes: {
      empty_description: "Add the first note about this deal.",
      more_actions: "More note actions",
    },
    progress: {
      label: "Agreement progress",
      now: "Now",
      rule: "Won needs a signature date and evidence. Lost needs a reason. A closed deal cannot be reopened.",
      mark_onboarded: "Mark onboarded",
      record_first_use: "Record first use",
      date_saved: "Date saved",
      future_date: "The date cannot be in the future",
      date_invalid:
        "Not saved: the date was not accepted. Use a date between 1900 and today.",
      date_error: "The date could not be saved. Try again.",
    },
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
    add_participant: "Ajouter",
    details: {
      title: "Détails",
      fee: "Honoraires",
      fee_value: "%{percent} % des dossiers gagnés",
      term: "Durée",
      term_years:
        "%{smart_count} an à partir de la signature |||| %{smart_count} ans à partir de la signature",
      term_months: "%{smart_count} mois à partir de la signature",
      term_not_set: "Durée non définie",
      expected_closing: "Clôture prévue",
      up_against: "Face à",
      no_categories: "Aucune",
      no_account_manager: "Non attribué",
    },
    estimate: {
      title: "Honoraires estimés",
      yearly: "Environ %{amount} par an",
      forecast: "Notre prévision, pas une valeur contractuelle.",
      cases: "dossiers par mois",
      win_rate: "taux de réussite attendu",
      average_award: "indemnité moyenne",
      fee: "nos honoraires",
      missing:
        "Ajoutez les dossiers par mois, le taux de réussite et l'indemnité moyenne pour voir une estimation annuelle.",
      add: "Ajouter une estimation",
      edit: "Modifier l'estimation",
      dialog: {
        description:
          "Une prévision pour planifier. Elle ne fait pas partie du contrat.",
        cases_per_month: "Dossiers par mois",
        win_rate_percent: "Taux de réussite attendu, %",
        average_award: "Indemnité moyenne, %{currency}",
        fee_percent: "Honoraires, % des dossiers gagnés",
        not_enough: "Pas encore assez d'éléments pour estimer",
        save: "Enregistrer l'estimation",
        confirm_remove:
          "Supprimer l'estimation annuelle ? Les honoraires de l'affaire seront aussi effacés.",
        remove: "Supprimer l'estimation",
      },
    },
    notes: {
      empty_description: "Ajoutez la première note sur cette affaire.",
      more_actions: "Plus d'actions sur la note",
    },
    progress: {
      label: "Progression de l'accord",
      now: "En cours",
      rule: "Une affaire gagnée exige une date et une preuve de signature. Une affaire perdue exige un motif. Une affaire clôturée ne peut pas être rouverte.",
      mark_onboarded: "Marquer comme intégrée",
      record_first_use: "Enregistrer la première utilisation",
      date_saved: "Date enregistrée",
      future_date: "La date ne peut pas être dans le futur",
      date_invalid:
        "Non enregistré : la date n'a pas été acceptée. Indiquez une date entre 1900 et aujourd'hui.",
      date_error: "La date n'a pas pu être enregistrée. Réessayez.",
    },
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
