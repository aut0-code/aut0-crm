import type { MessageSchema } from "./types";

const en = {
  title: "Campaign sending",
  loading: "Loading campaign sending",
  default_inbox: "Your connected inbox. The default",
  sent_today: "%{sent} of %{limit} today",
  no_inbox: "No inbox connected",
  no_inbox_hint: "Connect Gmail to send campaigns from your own inbox.",
  hours: "Hours",
  hours_range: "%{start} to %{end}, %{days}",
  weekdays: "weekdays",
  every_day: "every day",
  unsubscribe_line: "Unsubscribe line",
  unsubscribe_on: "On",
  unsubscribe_hint:
    "Every campaign email ends with a one-click unsubscribe link.",
  postal_address: "Postal address",
  not_set: "Not set",
  start_hour: "Start",
  end_hour: "End",
  weekdays_only: "Weekdays only",
  daily_limit: "Daily limit",
  daily_limit_hint: "Campaign emails a day from %{account}, at most %{max}.",
  validation: {
    end_hour: "Choose an end after the start.",
    daily_limit: "Enter a whole number from 1 to 200.",
  },
  errors: {
    load: "Campaign sending could not be loaded.",
    save: "Campaign sending was not saved. Try again.",
    forbidden: "Only an administrator can change campaign sending.",
    invalid:
      "Campaign sending was not saved. Check the address, the hours and the limit. Leave patient and claim details out.",
    inbox:
      "Campaign sending was not saved. That inbox is no longer available. Cancel and try again.",
  },
} as const;

const fr = {
  title: "Envoi des campagnes",
  loading: "Chargement de l’envoi des campagnes",
  default_inbox: "Votre boîte connectée. Par défaut",
  sent_today: "%{sent} sur %{limit} aujourd’hui",
  no_inbox: "Aucune boîte connectée",
  no_inbox_hint:
    "Connectez Gmail pour envoyer des campagnes depuis votre propre boîte.",
  hours: "Horaires",
  hours_range: "%{start} à %{end}, %{days}",
  weekdays: "en semaine",
  every_day: "tous les jours",
  unsubscribe_line: "Ligne de désabonnement",
  unsubscribe_on: "Activée",
  unsubscribe_hint:
    "Chaque e-mail de campagne se termine par un lien de désabonnement en un clic.",
  postal_address: "Adresse postale",
  not_set: "Non renseignée",
  start_hour: "Début",
  end_hour: "Fin",
  weekdays_only: "En semaine uniquement",
  daily_limit: "Limite quotidienne",
  daily_limit_hint:
    "E-mails de campagne par jour depuis %{account}, %{max} au plus.",
  validation: {
    end_hour: "Choisissez une fin après le début.",
    daily_limit: "Saisissez un nombre entier de 1 à 200.",
  },
  errors: {
    load: "L’envoi des campagnes n’a pas pu être chargé.",
    save: "L’envoi des campagnes n’a pas été enregistré. Réessayez.",
    forbidden: "Seul un administrateur peut modifier l’envoi des campagnes.",
    invalid:
      "L’envoi des campagnes n’a pas été enregistré. Vérifiez l’adresse, les horaires et la limite. N’indiquez aucune information sur un patient ou un dossier.",
    inbox:
      "L’envoi des campagnes n’a pas été enregistré. Cette boîte n’est plus disponible. Annulez et réessayez.",
  },
} satisfies MessageSchema<typeof en>;

export const campaignSendingMessages = { en, fr };
