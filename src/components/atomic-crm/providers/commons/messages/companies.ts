import type { MessageSchema } from "./types";

const en = {
  title: "Companies",
  load_error: "Companies could not be loaded.",
  filters: {
    title: "Filter companies",
    label: "Companies tools",
    any_vendor: "Any vendor",
    any_sector: "Any sector",
    sizes: {
      1: "1 employee",
      10: "2 to 9",
      50: "10 to 49",
      250: "50 to 249",
      500: "250 or more",
    },
  },
} as const;

const fr = {
  title: "Entreprises",
  load_error: "Impossible de charger les entreprises.",
  filters: {
    title: "Filtrer les entreprises",
    label: "Outils des entreprises",
    any_vendor: "Tous les prestataires",
    any_sector: "Tous les secteurs",
    sizes: {
      1: "1 employé",
      10: "2 à 9",
      50: "10 à 49",
      250: "50 à 249",
      500: "250 ou plus",
    },
  },
} satisfies MessageSchema<typeof en>;

export const companiesMessages = { en, fr };
