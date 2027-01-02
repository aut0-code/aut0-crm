import type { MessageSchema } from "./types";

const en = {
  title: "Campaigns",
  subtitle: "Nothing goes out until an approver approves the campaign.",
  new: "New campaign",
  wide_screen: "Use a wider screen to build a campaign.",
  loading: "Loading campaigns",
  load_error: "Campaigns could not be loaded.",
  off: "Campaigns are not available in this workspace.",
  limit: "Only the %{limit} most recently changed campaigns are shown.",
  tabs_label: "Show campaigns",
  tabs: {
    all: "All",
    running: "Running",
    needs_approval: "Needs approval",
    drafts: "Drafts",
    finished: "Finished",
  },
  columns: {
    campaign: "Campaign",
    status: "Status",
    sent: "Sent",
    replies: "Replies",
    meetings: "Meetings",
    prepared_by: "Prepared by",
  },
  statuses: {
    draft: "Draft",
    needs_approval: "Needs approval",
    approved: "Approved",
    running: "Running",
    paused: "Paused",
    finished: "Finished",
    rejected: "Rejected",
  },
  not_started: "Not started",
  sent_count: "%{sent} of %{total} messages",
  replies_count: "%{replies} of %{total}",
  empty: {
    title: "No campaigns yet",
    description: "Choose who to write to, then send it for approval.",
  },
  no_match: {
    title: "No campaigns here",
    description: "No campaign has this status.",
    show_all: "Show all campaigns",
  },
} as const;

const fr = {
  title: "Campagnes",
  subtitle: "Rien n’est envoyé avant qu’un approbateur approuve la campagne.",
  new: "Nouvelle campagne",
  wide_screen: "Utilisez un écran plus large pour créer une campagne.",
  loading: "Chargement des campagnes",
  load_error: "Les campagnes n’ont pas pu être chargées.",
  off: "Les campagnes ne sont pas disponibles dans cet espace.",
  limit:
    "Seules les %{limit} campagnes modifiées le plus récemment sont affichées.",
  tabs_label: "Afficher les campagnes",
  tabs: {
    all: "Toutes",
    running: "En cours",
    needs_approval: "À approuver",
    drafts: "Brouillons",
    finished: "Terminées",
  },
  columns: {
    campaign: "Campagne",
    status: "Statut",
    sent: "Envoyés",
    replies: "Réponses",
    meetings: "Rendez-vous",
    prepared_by: "Préparée par",
  },
  statuses: {
    draft: "Brouillon",
    needs_approval: "À approuver",
    approved: "Approuvée",
    running: "En cours",
    paused: "En pause",
    finished: "Terminée",
    rejected: "Refusée",
  },
  not_started: "Pas commencée",
  sent_count: "%{sent} messages sur %{total}",
  replies_count: "%{replies} sur %{total}",
  empty: {
    title: "Aucune campagne pour le moment",
    description:
      "Choisissez à qui écrire, puis envoyez la campagne pour approbation.",
  },
  no_match: {
    title: "Aucune campagne ici",
    description: "Aucune campagne n’a ce statut.",
    show_all: "Afficher toutes les campagnes",
  },
} satisfies MessageSchema<typeof en>;

export const campaignsMessages = { en, fr };
