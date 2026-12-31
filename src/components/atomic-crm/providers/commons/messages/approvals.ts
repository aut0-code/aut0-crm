import type { MessageSchema } from "./types";

const en = {
  title: "Approvals",
  pending: "Pending",
  empty: "No drafts are waiting for approval",
  decided: "Decided",
  load_error: "Approvals could not be loaded.",
  limit: "Only the newest %{limit} drafts are shown.",
  more_recipients: "and %{count} more",
  recipient_count: "%{smart_count} recipient |||| %{smart_count} recipients",
  version: "Version %{number}",
  prepared_by: "Prepared by %{name}",
  approved: "Approved",
  rejected: "Rejected",
  decided_by: "Decided by %{name}",
  reason: "Reason: %{reason}",
  draft_title: "Draft review",
  back: "Back to approvals",
  not_found: "This draft does not exist or you cannot see it.",
  draft_load_error: "This draft could not be loaded.",
  recipients: "Recipients",
  history: "Decision history",
  email: "Email",
  text: "Text message",
  no_history: "No decisions recorded yet.",
  decision: "Decision",
  load_new_version: "Load the new version",
  reload_draft: "Reload the draft",
  reason_label: "Reason (optional)",
  approve_blocked:
    "This draft cannot be approved because it has a do-not-contact recipient. You can still reject it.",
  approve_all: "Approve all %{count} recipients",
  approve: "Approve",
  reject_all: "Reject all %{count} recipients",
  reject: "Reject",
  direct: "Direct",
  shared: "Shared",
  problems: {
    stale:
      "This draft changed after you opened it. Nothing was approved or sent. Review the new version.",
    forbidden:
      "You cannot decide this draft. Only a designated approver who did not prepare it can.",
    recipient_restricted:
      "A recipient is now marked do not contact. Nothing was approved or sent. Reload the draft to see the reason or reject it.",
    conflict: "This version was already decided.",
    invalid:
      "The reason was not accepted. Leave out patient, claim and account identifiers.",
    not_found: "This draft does not exist or you cannot see it.",
    unknown:
      "The decision could not be confirmed. Nothing was sent. Reload the draft to check it.",
    not_refreshed:
      "The decision was saved, but this page could not be refreshed.",
  },
} as const;

const fr = {
  title: "Approbations",
  pending: "En attente",
  empty: "Aucun brouillon en attente d’approbation",
  decided: "Traités",
  load_error: "Impossible de charger les approbations.",
  limit: "Seuls les %{limit} brouillons les plus récents sont affichés.",
  more_recipients: "et %{count} de plus",
  recipient_count:
    "%{smart_count} destinataire |||| %{smart_count} destinataires",
  version: "Version %{number}",
  prepared_by: "Préparé par %{name}",
  approved: "Approuvé",
  rejected: "Refusé",
  decided_by: "Décidé par %{name}",
  reason: "Motif : %{reason}",
  draft_title: "Relecture du brouillon",
  back: "Retour aux approbations",
  not_found: "Ce brouillon n’existe pas ou vous n’y avez pas accès.",
  draft_load_error: "Impossible de charger ce brouillon.",
  recipients: "Destinataires",
  history: "Historique des décisions",
  email: "E-mail",
  text: "SMS",
  no_history: "Aucune décision enregistrée pour le moment.",
  decision: "Décision",
  load_new_version: "Charger la nouvelle version",
  reload_draft: "Recharger le brouillon",
  reason_label: "Motif (facultatif)",
  approve_blocked:
    "Ce brouillon ne peut pas être approuvé, car l’un de ses destinataires ne doit pas être contacté. Vous pouvez toujours le refuser.",
  approve_all: "Approuver pour les %{count} destinataires",
  approve: "Approuver",
  reject_all: "Refuser pour les %{count} destinataires",
  reject: "Refuser",
  direct: "Directe",
  shared: "Partagée",
  problems: {
    stale:
      "Ce brouillon a changé après son ouverture. Rien n’a été approuvé ni envoyé. Relisez la nouvelle version.",
    forbidden:
      "Vous ne pouvez pas décider pour ce brouillon. Seul un approbateur désigné qui ne l’a pas préparé peut le faire.",
    recipient_restricted:
      "Un destinataire est désormais à ne pas contacter. Rien n’a été approuvé ni envoyé. Rechargez le brouillon pour voir le motif ou le refuser.",
    conflict: "Cette version a déjà fait l’objet d’une décision.",
    invalid:
      "Le motif n’a pas été accepté. N’indiquez aucun identifiant de patient, de dossier ou de compte.",
    not_found: "Ce brouillon n’existe pas ou vous n’y avez pas accès.",
    unknown:
      "La décision n’a pas pu être confirmée. Rien n’a été envoyé. Rechargez le brouillon pour vérifier.",
    not_refreshed:
      "La décision a été enregistrée, mais cette page n’a pas pu être actualisée.",
  },
} satisfies MessageSchema<typeof en>;

export const approvalsMessages = { en, fr };
