import type { MessageSchema } from "./types";

const en = {
  brand_headline: "Every draft waits for a person to say yes.",
  brand_body:
    "Drafts, replies, follow-ups and agreements for the providers aut0 works with.",
  sign_in_title: "Welcome back",
} as const;

const fr = {
  brand_headline: "Chaque brouillon attend l’accord d’une personne.",
  brand_body:
    "Brouillons, réponses, relances et contrats pour les prestataires avec lesquels aut0 travaille.",
  sign_in_title: "Bon retour parmi nous",
} satisfies MessageSchema<typeof en>;

export const accessMessages = { en, fr };
