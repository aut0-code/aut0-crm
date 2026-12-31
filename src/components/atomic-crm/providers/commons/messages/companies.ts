import type { MessageSchema } from "./types";

const en = {
  title: "Companies",
  load_error: "Companies could not be loaded.",
  contacts: {
    table_label: "Contacts at %{name}",
    name: "Name",
    status: "Status",
    last_activity: "Last activity",
    today: "Today",
    view_all: "View all contacts (%{total})",
    empty_description: "Add the first person who works here.",
    reach_error: "Reach could not be loaded.",
    reach: {
      title: "Reach",
      direct: "Direct",
      shared: "Shared office",
      blocked: "Do not contact",
      none: "No channel",
    },
  },
  deals: {
    empty: "No deals yet.",
    view_all: "View all deals (%{total})",
    expected: "expected %{date}",
    signed: "signed %{date}",
    onboarded: "onboarded %{date}",
    in_use_since: "in use since %{date}",
  },
  vendor: {
    not_known: "We do not know who handles their billing or NSA disputes.",
    add: "Add what you know",
  },
  details: {
    title: "Details",
    phone: "Phone",
    added: "Added",
  },
  about: {
    title: "About",
  },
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
  contacts: {
    table_label: "Contacts de %{name}",
    name: "Nom",
    status: "Statut",
    last_activity: "Dernière activité",
    today: "Aujourd'hui",
    view_all: "Voir tous les contacts (%{total})",
    empty_description: "Ajoutez la première personne qui travaille ici.",
    reach_error: "Impossible de charger les accès aux contacts.",
    reach: {
      title: "Accès",
      direct: "Direct",
      shared: "Cabinet partagé",
      blocked: "Ne pas contacter",
      none: "Aucun canal",
    },
  },
  deals: {
    empty: "Aucune affaire pour le moment.",
    view_all: "Voir toutes les affaires (%{total})",
    expected: "prévue le %{date}",
    signed: "signée le %{date}",
    onboarded: "intégrée le %{date}",
    in_use_since: "utilisée depuis le %{date}",
  },
  vendor: {
    not_known:
      "Nous ne savons pas qui gère leur facturation ou leurs litiges NSA.",
    add: "Ajouter ce que vous savez",
  },
  details: {
    title: "Détails",
    phone: "Téléphone",
    added: "Ajoutée le",
  },
  about: {
    title: "À propos",
  },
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
