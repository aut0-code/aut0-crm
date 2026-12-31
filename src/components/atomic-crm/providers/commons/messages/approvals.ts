import type { MessageSchema } from "./types";

const en = {
  title: "Approvals",
  subtitle: "Read every recipient and the exact message before you decide.",
  pending: "Pending",
  empty: "No drafts are waiting for approval",
  empty_description: "New drafts appear here when they are ready to review.",
  decided: "Decided",
  load_error: "Approvals could not be loaded.",
  limit: "Only the newest %{limit} drafts are shown.",
  queue_recipients:
    "%{smart_count} recipient: %{addresses} |||| %{smart_count} recipients: %{addresses}",
  more_recipients: "and %{count} more",
  recipient_count: "%{smart_count} recipient |||| %{smart_count} recipients",
  version: "Version %{number}",
  prepared_by: "Prepared by %{name}",
  prepared_today: "Version %{number}, prepared by %{name} at %{date}",
  prepared_yesterday: "Version %{number}, prepared by %{name} %{date}",
  prepared_on: "Version %{number}, prepared by %{name} on %{date}",
  approved: "Approved",
  rejected: "Rejected",
  approved_by: "Approved by %{name}, %{date}",
  rejected_by: "Rejected by %{name}, %{date}",
  decided_by: "Decided by %{name}",
  reason: "Reason: %{reason}",
  draft_title: "Draft review",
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
  filters: {
    title: "Filter drafts",
    label: "Approvals tools",
    decision: "Decision",
    prepared_by: "Prepared by",
    recipients: "Recipients",
    shared: "Includes a shared inbox",
    multiple: "More than one person",
    no_match: "No drafts match these filters",
    no_match_description: "Remove a filter to see more drafts.",
    clear: "Clear filters",
  },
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
  subtitle: "Lisez chaque destinataire et le message exact avant de décider.",
  pending: "En attente",
  empty: "Aucun brouillon en attente d’approbation",
  empty_description:
    "Les nouveaux brouillons apparaissent ici dès qu’ils sont prêts à être relus.",
  decided: "Traités",
  load_error: "Impossible de charger les approbations.",
  limit: "Seuls les %{limit} brouillons les plus récents sont affichés.",
  queue_recipients:
    "%{smart_count} destinataire : %{addresses} |||| %{smart_count} destinataires : %{addresses}",
  more_recipients: "et %{count} de plus",
  recipient_count:
    "%{smart_count} destinataire |||| %{smart_count} destinataires",
  version: "Version %{number}",
  prepared_by: "Préparé par %{name}",
  prepared_today: "Version %{number}, préparée par %{name} à %{date}",
  prepared_yesterday: "Version %{number}, préparée par %{name} %{date}",
  prepared_on: "Version %{number}, préparée par %{name} le %{date}",
  approved: "Approuvé",
  rejected: "Refusé",
  approved_by: "Approuvé par %{name}, %{date}",
  rejected_by: "Refusé par %{name}, %{date}",
  decided_by: "Décidé par %{name}",
  reason: "Motif : %{reason}",
  draft_title: "Relecture du brouillon",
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
  filters: {
    title: "Filtrer les brouillons",
    label: "Outils des approbations",
    decision: "Décision",
    prepared_by: "Préparé par",
    recipients: "Destinataires",
    shared: "Inclut une adresse partagée",
    multiple: "Plusieurs personnes",
    no_match: "Aucun brouillon ne correspond à ces filtres",
    no_match_description: "Retirez un filtre pour voir plus de brouillons.",
    clear: "Effacer les filtres",
  },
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
