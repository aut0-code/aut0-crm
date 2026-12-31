import type { MessageSchema } from "./types";

const en = {
  title: "Companies",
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
} as const;

const fr = {
  title: "Entreprises",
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
} satisfies MessageSchema<typeof en>;

export const companiesMessages = { en, fr };
