import type { MessageSchema } from "./types";

const en = {
  subtitle: "Choose what the CRM can use from your Google account.",
  services_hint: "Gmail, Calendar and Drive",
  off: "Google connections are turned off on this server.",
  gmail: {
    title: "Gmail",
    description:
      "Saves emails with people in the CRM. Sends only messages an approver has approved.",
  },
  calendar: {
    title: "Google Calendar",
    description:
      "Shows your meetings, finds free times and sends invitations you confirm.",
  },
  drive: {
    title: "Google Drive",
    description:
      "Creates a folder for each company. Opens only that folder and files you attach.",
  },
  only: {
    read_mail: "Can read email, but not send it.",
    send_mail: "Can send email, but not read it.",
    read_calendar: "Can read calendars, but not change events.",
    write_calendar: "Can change events, but not read whole calendars.",
  },
  other_account:
    "You connected this account, but it is not the address you sign in with.",
  disconnect_title: "Disconnect %{account}?",
  disconnect_content:
    "Gmail, Google Calendar and Google Drive all stop working in the CRM for this account.",
} as const;

const fr = {
  subtitle: "Choisissez ce que le CRM peut utiliser dans votre compte Google.",
  services_hint: "Gmail, Agenda et Drive",
  off: "Les connexions Google sont désactivées sur ce serveur.",
  gmail: {
    title: "Gmail",
    description:
      "Enregistre les e-mails échangés avec les personnes du CRM. N’envoie que les messages validés par un approbateur.",
  },
  calendar: {
    title: "Google Agenda",
    description:
      "Affiche vos rendez-vous, trouve des créneaux libres et envoie les invitations que vous confirmez.",
  },
  drive: {
    title: "Google Drive",
    description:
      "Crée un dossier pour chaque entreprise. N’ouvre que ce dossier et les fichiers que vous joignez.",
  },
  only: {
    read_mail: "Peut lire les e-mails, mais pas en envoyer.",
    send_mail: "Peut envoyer des e-mails, mais pas les lire.",
    read_calendar: "Peut lire les agendas, mais pas modifier les événements.",
    write_calendar:
      "Peut modifier les événements, mais pas lire les agendas entiers.",
  },
  other_account:
    "Vous avez connecté ce compte, mais ce n’est pas l’adresse avec laquelle vous vous connectez.",
  disconnect_title: "Déconnecter %{account} ?",
  disconnect_content:
    "Gmail, Google Agenda et Google Drive cesseront tous de fonctionner dans le CRM pour ce compte.",
} satisfies MessageSchema<typeof en>;

export const googleConnectionsMessages = { en, fr };
