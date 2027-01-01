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
  disconnect_title: "Déconnecter %{account} ?",
  disconnect_content:
    "Gmail, Google Agenda et Google Drive cesseront tous de fonctionner dans le CRM pour ce compte.",
} satisfies MessageSchema<typeof en>;

export const googleConnectionsMessages = { en, fr };
