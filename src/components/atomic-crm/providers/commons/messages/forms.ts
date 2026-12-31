import type { MessageSchema } from "./types";

const en = {
  edit_contact: "Edit contact",
  new_contact: "New contact",
  edit_company: "Edit company",
  new_company: "New company",
  save_company: "Save company",
  delete_company: "Delete company",
  required_field: "%{field} (required)",
  company_section: "Company",
  company_note: "What it is and who it works with.",
  contact_details_section: "Contact details",
  contact_details_note: "How to reach the office.",
  context_section: "Context",
  context_note: "Anything the next person should know.",
} as const;

const fr = {
  edit_contact: "Modifier le contact",
  new_contact: "Nouveau contact",
  edit_company: "Modifier l'entreprise",
  new_company: "Nouvelle entreprise",
  save_company: "Enregistrer l'entreprise",
  delete_company: "Supprimer l'entreprise",
  required_field: "%{field} (obligatoire)",
  company_section: "Entreprise",
  company_note: "Ce qu'elle est et avec qui elle travaille.",
  contact_details_section: "Coordonnées",
  contact_details_note: "Comment joindre le bureau.",
  context_section: "Contexte",
  context_note: "Tout ce que la prochaine personne devrait savoir.",
} satisfies MessageSchema<typeof en>;

export const formsMessages = { en, fr };
