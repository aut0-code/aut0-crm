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
  join_title: "Join aut0 CRM",
  join_subtitle: "Choose a password to finish.",
  join_subtitle_google:
    "Your invitation is ready. Choose how you want to sign in.",
  join_ready: "Your invitation is ready.",
  continue_google: "Continue with Google",
  google_pick_hint: "Pick the Google account for the address above.",
  google_mismatch:
    "That Google account doesn't match this invitation. Use %{email}, or choose a password.",
  password_divider: "or choose a password",
  google_domain_only: "Google sign-in is only for %{domain} accounts.",
  new_password: "New password",
  save_password: "Save password and continue",
  save_password_failed: "The password could not be saved. Try again.",
  link_expired_title: "This link no longer works",
  link_expired_reason: "Invitation links expire and can be used once.",
  link_expired_help:
    "If you already joined, sign in. If not, ask an administrator to send a new invitation.",
  recovery_expired_reason: "Password reset links expire and can be used once.",
  recovery_expired_help: "Request a new link to choose your password.",
  request_new_link: "Request a new link",
  link_unavailable:
    "The link could not be opened. Check your connection and try again.",
  go_to_sign_in: "Go to sign in",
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
  join_title: "Rejoindre aut0 CRM",
  join_subtitle: "Choisissez un mot de passe pour terminer.",
  join_subtitle_google:
    "Votre invitation est prête. Choisissez comment vous connecter.",
  join_ready: "Votre invitation est prête.",
  continue_google: "Continuer avec Google",
  google_pick_hint: "Choisissez le compte Google de l’adresse ci-dessus.",
  google_mismatch:
    "Ce compte Google ne correspond pas à cette invitation. Utilisez %{email} ou choisissez un mot de passe.",
  password_divider: "ou choisissez un mot de passe",
  google_domain_only:
    "La connexion avec Google est réservée aux comptes %{domain}.",
  new_password: "Nouveau mot de passe",
  save_password: "Enregistrer et continuer",
  save_password_failed:
    "Le mot de passe n’a pas pu être enregistré. Réessayez.",
  link_expired_title: "Ce lien ne fonctionne plus",
  link_expired_reason:
    "Les liens d’invitation expirent et ne servent qu’une fois.",
  link_expired_help:
    "Si vous avez déjà rejoint aut0 CRM, connectez-vous. Sinon, demandez à un administrateur de vous envoyer une nouvelle invitation.",
  recovery_expired_reason:
    "Les liens de réinitialisation du mot de passe expirent et ne servent qu’une fois.",
  recovery_expired_help:
    "Demandez un nouveau lien pour choisir votre mot de passe.",
  request_new_link: "Demander un nouveau lien",
  link_unavailable:
    "Le lien n’a pas pu être ouvert. Vérifiez votre connexion et réessayez.",
  go_to_sign_in: "Aller à la connexion",
} satisfies MessageSchema<typeof en>;

export const accessMessages = { en, fr };
