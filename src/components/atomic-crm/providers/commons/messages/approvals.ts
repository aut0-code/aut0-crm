import type { MessageSchema } from "./types";

const en = {
  title: "Approvals",
  subtitle: "Read every recipient and the exact message before you decide.",
  pending: "Pending",
  pending_approval: "Pending approval",
  empty: "No drafts are waiting for approval",
  empty_description: "New drafts appear here when they are ready to review.",
  decided: "Decided",
  load_error: "Approvals could not be loaded.",
  limit: "Only the newest %{limit} drafts are shown.",
  queue_recipients:
    "%{smart_count} recipient: %{addresses} |||| %{smart_count} recipients: %{addresses}",
  more_recipients: "and %{count} more",
  recipient_count: "%{smart_count} recipient |||| %{smart_count} recipients",
  prepared_today: "Version %{number}, prepared by %{name} at %{date}",
  prepared_yesterday: "Version %{number}, prepared by %{name} %{date}",
  prepared_on: "Version %{number}, prepared by %{name} on %{date}",
  approved: "Approved",
  rejected: "Rejected",
  approved_by: "Approved by %{name}, %{date}",
  rejected_by: "Rejected by %{name}, %{date}",
  self_approved_by: "%{name} approved their own draft, %{date}",
  self_approved_by_you: "You approved your own draft, %{date}",
  version_approved: "Version %{number} was approved %{when}",
  version_approved_by: "Version %{number} was approved by %{name} %{when}",
  version_rejected: "Version %{number} was rejected %{when}",
  version_rejected_by: "Version %{number} was rejected by %{name} %{when}",
  version_self_approved: "Version %{number} was approved by its author %{when}",
  version_self_approved_by:
    "%{name} approved their own draft (version %{number}) %{when}",
  version_self_approved_by_you:
    "You approved your own draft (version %{number}) %{when}",
  when_today: "at %{date}",
  when_yesterday: "%{date}",
  when_on: "on %{date}",
  quoted_reason: '%{sentence}: "%{reason}"',
  draft_title: "Draft review",
  back_to_queue: "Back to approvals",
  not_found: "This draft does not exist or you cannot see it.",
  draft_load_error: "This draft could not be loaded.",
  recipient: "Recipient",
  recipient_heading: "Recipient %{position} of %{count}",
  recipients: "Recipients",
  history: "Decision history",
  email: "Email",
  text: "Text message",
  show_history: "Show history",
  hide_history: "Hide history",
  message: "Message",
  message_to: "Message to %{name}",
  recipient_position: "%{position} of %{count}",
  previous_recipient: "Previous recipient",
  next_recipient: "Next recipient",
  decision: "Decision",
  load_new_version: "Load the new version",
  reload_draft: "Reload the draft",
  reason_label: "Reason (optional)",
  reason_placeholder:
    "Shown in the decision history. Leave out patient, claim and account details.",
  approve_blocked:
    "This draft cannot be approved because it has a do-not-contact recipient. You can still reject it.",
  approve_all: "Approve all %{count} recipients",
  approve: "Approve",
  reject_all: "Reject all %{count} recipients",
  reject: "Reject",
  you_approved:
    "You approved version %{number}. Any edit needs a new decision.",
  you_approved_all:
    "You approved version %{number} for all %{count} recipients. Any edit needs a new decision.",
  you_self_approved:
    "You approved version %{number} of your own draft. Any edit needs a new decision.",
  you_self_approved_all:
    "You approved version %{number} of your own draft for all %{count} recipients. Any edit needs a new decision.",
  you_rejected:
    "You rejected version %{number}. Any edit needs a new decision.",
  you_rejected_all:
    "You rejected version %{number} for all %{count} recipients. Any edit needs a new decision.",
  self_approval_notice:
    "You wrote this draft. You can approve it because it sends from your own inbox.",
  denial: {
    other_approver_inbox:
      "You wrote this draft, and it does not send from your own connected inbox. Another approver must decide.",
    other_approver_collaborator:
      "Another teammate also prepared a version of this draft. Another approver must decide.",
  },
  direct: "Direct",
  shared: "Shared office",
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
  pending_approval: "En attente d’approbation",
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
  prepared_today: "Version %{number}, préparée par %{name} à %{date}",
  prepared_yesterday: "Version %{number}, préparée par %{name} %{date}",
  prepared_on: "Version %{number}, préparée par %{name} le %{date}",
  approved: "Approuvé",
  rejected: "Refusé",
  approved_by: "Approuvé par %{name}, %{date}",
  rejected_by: "Refusé par %{name}, %{date}",
  self_approved_by: "%{name} a approuvé son propre brouillon, %{date}",
  self_approved_by_you: "Vous avez approuvé votre propre brouillon, %{date}",
  version_approved: "La version %{number} a été approuvée %{when}",
  version_approved_by:
    "La version %{number} a été approuvée par %{name} %{when}",
  version_rejected: "La version %{number} a été refusée %{when}",
  version_rejected_by: "La version %{number} a été refusée par %{name} %{when}",
  version_self_approved:
    "La version %{number} a été approuvée par la personne qui l’a préparée %{when}",
  version_self_approved_by:
    "%{name} a approuvé son propre brouillon (version %{number}) %{when}",
  version_self_approved_by_you:
    "Vous avez approuvé votre propre brouillon (version %{number}) %{when}",
  when_today: "à %{date}",
  when_yesterday: "%{date}",
  when_on: "le %{date}",
  quoted_reason: "%{sentence} : « %{reason} »",
  draft_title: "Relecture du brouillon",
  back_to_queue: "Retour aux approbations",
  not_found: "Ce brouillon n’existe pas ou vous n’y avez pas accès.",
  draft_load_error: "Impossible de charger ce brouillon.",
  recipient: "Destinataire",
  recipient_heading: "Destinataire %{position} sur %{count}",
  recipients: "Destinataires",
  history: "Historique des décisions",
  email: "E-mail",
  text: "SMS",
  show_history: "Afficher l’historique",
  hide_history: "Masquer l’historique",
  message: "Message",
  message_to: "Message à %{name}",
  recipient_position: "%{position} sur %{count}",
  previous_recipient: "Destinataire précédent",
  next_recipient: "Destinataire suivant",
  decision: "Décision",
  load_new_version: "Charger la nouvelle version",
  reload_draft: "Recharger le brouillon",
  reason_label: "Motif (facultatif)",
  reason_placeholder:
    "Visible dans l’historique des décisions. N’indiquez aucun détail de patient, de dossier ou de compte.",
  approve_blocked:
    "Ce brouillon ne peut pas être approuvé, car l’un de ses destinataires ne doit pas être contacté. Vous pouvez toujours le refuser.",
  approve_all: "Approuver pour les %{count} destinataires",
  approve: "Approuver",
  reject_all: "Refuser pour les %{count} destinataires",
  reject: "Refuser",
  you_approved:
    "Vous avez approuvé la version %{number}. Toute modification exige une nouvelle décision.",
  you_approved_all:
    "Vous avez approuvé la version %{number} pour les %{count} destinataires. Toute modification exige une nouvelle décision.",
  you_self_approved:
    "Vous avez approuvé la version %{number} de votre propre brouillon. Toute modification exige une nouvelle décision.",
  you_self_approved_all:
    "Vous avez approuvé la version %{number} de votre propre brouillon pour les %{count} destinataires. Toute modification exige une nouvelle décision.",
  you_rejected:
    "Vous avez refusé la version %{number}. Toute modification exige une nouvelle décision.",
  you_rejected_all:
    "Vous avez refusé la version %{number} pour les %{count} destinataires. Toute modification exige une nouvelle décision.",
  self_approval_notice:
    "Vous avez écrit ce brouillon. Vous pouvez l’approuver, car il part de votre propre boîte.",
  denial: {
    other_approver_inbox:
      "Vous avez écrit ce brouillon, et il ne part pas de votre propre boîte connectée. Un autre approbateur doit décider.",
    other_approver_collaborator:
      "Un autre membre de l’équipe a aussi préparé une version de ce brouillon. Un autre approbateur doit décider.",
  },
  direct: "Directe",
  shared: "Bureau partagé",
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
