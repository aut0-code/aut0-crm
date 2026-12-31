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
  },
} satisfies MessageSchema<typeof en>;

export const dealsMessages = { en, fr };
