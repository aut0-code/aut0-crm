import type { MessageSchema } from "./types";

const en = {
  brand_headline: "Every draft waits for a person to say yes.",
  brand_body:
    "Drafts, replies, follow-ups and agreements for the providers aut0 works with.",
  sign_in_title: "Welcome back",
  sign_in_subtitle: "Sign in to aut0 CRM.",
  opening_google: "Opening Google",
  email_divider: "or use your email",
  email_placeholder: "name@example.com",
  invitation_note:
    "Accounts are by invitation. Ask an administrator if you need access.",
} as const;

const fr = {
  brand_headline: "Chaque brouillon attend l’accord d’une personne.",
  brand_body:
    "Brouillons, réponses, relances et contrats pour les prestataires avec lesquels aut0 travaille.",
  sign_in_title: "Bon retour parmi nous",
  sign_in_subtitle: "Connectez-vous à aut0 CRM.",
  opening_google: "Ouverture de Google",
  email_divider: "ou utilisez votre e-mail",
  email_placeholder: "nom@exemple.com",
  invitation_note:
    "Les comptes fonctionnent sur invitation. Demandez l’accès à un administrateur.",
} satisfies MessageSchema<typeof en>;

export const accessMessages = { en, fr };
