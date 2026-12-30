const en = {
  brand_headline: "Every draft waits for a person to say yes.",
  brand_body:
    "Drafts, replies, follow-ups and agreements for the providers aut0 works with.",
} as const;

const fr = {
  brand_headline: "Chaque brouillon attend l’accord d’une personne.",
  brand_body:
    "Brouillons, réponses, relances et contrats pour les prestataires avec lesquels aut0 travaille.",
} satisfies Record<keyof typeof en, string>;

export const accessMessages = { en, fr };
