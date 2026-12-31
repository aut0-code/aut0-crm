import type { MessageSchema } from "./types";

const en = {
  edit_contact: "Edit contact",
  new_contact: "New contact",
  contact: {
    person: "Person",
    person_note: "Who they are and where they work.",
    first_name: "First name (required)",
    last_name: "Last name (required)",
    title: "Title or specialty",
    practice: "Practice",
    gender: "Gender",
    gender_placeholder: "Choose",
    linkedin: "LinkedIn",
    reach: "Reach",
    reach_note:
      "A direct channel reaches this person. A shared office inbox is read by several people.",
    email: "Email address",
    phone: "Phone number",
    context: "Context",
    context_note: "Anything the next person should know.",
    background: "Background",
    account_manager: "Account manager",
    delete: "Delete contact",
    save: "Save contact",
  },
} as const;

const fr = {
  edit_contact: "Modifier le contact",
  new_contact: "Nouveau contact",
  contact: {
    person: "Personne",
    person_note: "Qui est cette personne et où elle travaille.",
    first_name: "Prénom (obligatoire)",
    last_name: "Nom (obligatoire)",
    title: "Titre ou spécialité",
    practice: "Cabinet",
    gender: "Genre",
    gender_placeholder: "Choisir",
    linkedin: "LinkedIn",
    reach: "Coordonnées",
    reach_note:
      "Un canal direct joint cette personne. Une boîte partagée par le cabinet est lue par plusieurs personnes.",
    email: "Adresse e-mail",
    phone: "Numéro de téléphone",
    context: "Contexte",
    context_note: "Ce que la prochaine personne doit savoir.",
    background: "Informations de contexte",
    account_manager: "Responsable de compte",
    delete: "Supprimer le contact",
    save: "Enregistrer le contact",
  },
} satisfies MessageSchema<typeof en>;

export const formsMessages = { en, fr };
