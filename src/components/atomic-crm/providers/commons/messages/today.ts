import type { MessageSchema } from "./types";

const en = {
  title: "Today",
  tools_label: "Today tools",
  recently_opened: "Recently opened",
  recently_opened_loading: "Loading recently opened contacts",
  band: {
    decide:
      "%{smart_count} draft needs your decision |||| %{smart_count} drafts need your decision",
    waiting:
      "%{smart_count} draft is waiting for an approver |||| %{smart_count} drafts are waiting for an approver",
    note: "Nothing is sent until an approver decides. Any change to a draft asks again.",
    all_approvals: "All approvals",
    recipients:
      "%{smart_count} recipient: %{address} |||| %{smart_count} recipients: %{address}",
    more_recipients: "and %{smart_count} more |||| and %{smart_count} more",
    prepared: "%{name}, %{date}",
    prepared_today:
      "%{smart_count} recipient, prepared by %{name} at %{date} |||| %{smart_count} recipients, prepared by %{name} at %{date}",
    prepared_yesterday:
      "%{smart_count} recipient, prepared by %{name} %{date} |||| %{smart_count} recipients, prepared by %{name} %{date}",
    prepared_earlier:
      "%{smart_count} recipient, prepared by %{name} on %{date} |||| %{smart_count} recipients, prepared by %{name} on %{date}",
    no_subject: "No subject",
    review: "Review",
    open: "Open",
    review_drafts: "Review drafts",
    open_drafts: "Open drafts",
    empty: "No drafts are waiting for approval.",
    see_decided: "See decided drafts",
    loading: "Loading drafts",
    load_error: "Approvals could not be loaded.",
  },
  interested_replies: {
    title: "Interested replies",
    interested: "Interested",
    meeting_accepted: "Meeting accepted",
    loading: "Loading interested replies",
    load_error: "Interested replies could not be loaded.",
  },
  replies: {
    title: "Reply review",
    subtitle: "Match shared-inbox replies to the right practice or person.",
    to_review:
      "%{smart_count} reply to review |||| %{smart_count} replies to review",
    review: "Review replies",
    load_error: "Replies could not be loaded.",
    limit: "Only the newest %{limit} replies are shown.",
    needs_match: "Needs a match",
    needs_match_empty: "No replies need a match.",
    matched: "Recently matched",
    matched_empty: "No replies were matched in the last 30 days.",
    known: "Replies",
    known_empty: "No replies from known contacts in the last 30 days.",
    logged: "Logged as activity",
    mark_interested: "Mark interested",
    mark_meeting: "Meeting accepted",
    agreement: "Initial agreement",
    evidence: "Evidence",
    interest_problems: {
      conflict: "This reply was logged with other details. Reload the page.",
      unknown: "The interest could not be confirmed. Try again.",
    },
    open_email: "Open in Gmail",
    company: "Practice #%{id}",
    match: "Match",
    match_to: "Match to",
    practice: "Practice",
    person: "Person",
    reason: "Reason",
    reason_placeholder: "Leave out patient, claim and account details.",
    save: "Save match",
    cancel: "Cancel",
    reload: "Reload replies",
    agent_note: "Agent sessions cannot match replies. A teammate has to do it.",
    problems: {
      forbidden: "Only a CRM teammate can match replies.",
      invalid:
        "Give a short reason without patient, claim or account details, then try again.",
      not_found: "This reply is no longer available.",
      conflict: "A teammate already matched this reply to another record.",
      unknown: "The match could not be saved. Try again.",
    },
  },
  follow_ups: {
    title: "Follow-ups",
    add: "Add follow-up",
    see_all: "See all",
    overdue: "Overdue",
    today: "Today",
    tomorrow: "Tomorrow",
    this_week: "This week",
    later: "Later",
    type_with: "%{type} with",
    with: "With",
    actions: "Follow-up actions",
    mark_done: "Mark done: %{text}",
    marked_done: "Follow-up marked done",
    save_error: "Could not mark the follow-up done.",
    empty: "No follow-ups yet",
    loading: "Loading follow-ups",
    load_error: "Follow-ups could not be loaded.",
  },
} as const;

const fr = {
  title: "Aujourd'hui",
  tools_label: "Outils d'Aujourd'hui",
  recently_opened: "Ouverts récemment",
  recently_opened_loading: "Chargement des contacts ouverts récemment",
  band: {
    decide:
      "%{smart_count} brouillon attend votre décision |||| %{smart_count} brouillons attendent votre décision",
    waiting:
      "%{smart_count} brouillon attend un approbateur |||| %{smart_count} brouillons attendent un approbateur",
    note: "Rien n'est envoyé avant la décision d'un approbateur. Toute modification d'un brouillon demande une nouvelle décision.",
    all_approvals: "Toutes les approbations",
    recipients:
      "%{smart_count} destinataire : %{address} |||| %{smart_count} destinataires : %{address}",
    more_recipients: "et %{smart_count} autre |||| et %{smart_count} autres",
    prepared: "%{name}, %{date}",
    prepared_today:
      "%{smart_count} destinataire, préparé par %{name} à %{date} |||| %{smart_count} destinataires, préparé par %{name} à %{date}",
    prepared_yesterday:
      "%{smart_count} destinataire, préparé par %{name} %{date} |||| %{smart_count} destinataires, préparé par %{name} %{date}",
    prepared_earlier:
      "%{smart_count} destinataire, préparé par %{name} le %{date} |||| %{smart_count} destinataires, préparé par %{name} le %{date}",
    no_subject: "Sans objet",
    review: "Examiner",
    open: "Ouvrir",
    review_drafts: "Examiner les brouillons",
    open_drafts: "Ouvrir les brouillons",
    empty: "Aucun brouillon n'attend d'approbation.",
    see_decided: "Voir les brouillons traités",
    loading: "Chargement des brouillons",
    load_error: "Les approbations n'ont pas pu être chargées.",
  },
  interested_replies: {
    title: "Réponses intéressées",
    interested: "Intéressé",
    meeting_accepted: "Rendez-vous accepté",
    loading: "Chargement des réponses intéressées",
    load_error: "Les réponses intéressées n'ont pas pu être chargées.",
  },
  replies: {
    title: "Examen des réponses",
    subtitle:
      "Associez les réponses des boîtes partagées au bon cabinet ou à la bonne personne.",
    to_review:
      "%{smart_count} réponse à examiner |||| %{smart_count} réponses à examiner",
    review: "Examiner les réponses",
    load_error: "Les réponses n'ont pas pu être chargées.",
    limit: "Seules les %{limit} réponses les plus récentes sont affichées.",
    needs_match: "À associer",
    needs_match_empty: "Aucune réponse à associer.",
    matched: "Associées récemment",
    matched_empty: "Aucune réponse associée au cours des 30 derniers jours.",
    known: "Réponses",
    known_empty:
      "Aucune réponse de contacts connus au cours des 30 derniers jours.",
    logged: "Enregistrée comme activité",
    mark_interested: "Marquer comme intéressé",
    mark_meeting: "Rendez-vous accepté",
    agreement: "Accord initial",
    evidence: "Preuve",
    interest_problems: {
      conflict:
        "Cette réponse a été enregistrée avec d'autres détails. Rechargez la page.",
      unknown: "L'intérêt n'a pas pu être confirmé. Réessayez.",
    },
    open_email: "Ouvrir dans Gmail",
    company: "Cabinet n° %{id}",
    match: "Associer",
    match_to: "Associer à",
    practice: "Cabinet",
    person: "Personne",
    reason: "Motif",
    reason_placeholder:
      "N'indiquez aucun détail de patient, de dossier ou de compte.",
    save: "Enregistrer l'association",
    cancel: "Annuler",
    reload: "Recharger les réponses",
    agent_note:
      "Les sessions d'agent ne peuvent pas associer de réponses. Un membre de l'équipe doit le faire.",
    problems: {
      forbidden: "Seul un membre de l'équipe CRM peut associer des réponses.",
      invalid:
        "Donnez un motif court, sans détail de patient, de dossier ou de compte, puis réessayez.",
      not_found: "Cette réponse n'est plus disponible.",
      conflict:
        "Un membre de l'équipe a déjà associé cette réponse à une autre fiche.",
      unknown: "L'association n'a pas pu être enregistrée. Réessayez.",
    },
  },
  follow_ups: {
    title: "Suivis",
    add: "Ajouter un suivi",
    see_all: "Tout voir",
    overdue: "En retard",
    today: "Aujourd'hui",
    tomorrow: "Demain",
    this_week: "Cette semaine",
    later: "Plus tard",
    type_with: "%{type} avec",
    with: "Avec",
    actions: "Actions du suivi",
    mark_done: "Marquer comme fait : %{text}",
    marked_done: "Suivi marqué comme fait",
    save_error: "Le suivi n'a pas pu être marqué comme fait.",
    empty: "Aucun suivi pour le moment",
    loading: "Chargement des suivis",
    load_error: "Les suivis n'ont pas pu être chargés.",
  },
} satisfies MessageSchema<typeof en>;

export const todayMessages = { en, fr };
