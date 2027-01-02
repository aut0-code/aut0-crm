import type { MessageSchema } from "./types";

const en = {
  title: "Campaigns",
  subtitle: "Nothing goes out until an approver approves the campaign.",
  new: "New campaign",
  edit: "Edit campaign",
  show_list: "All campaigns",
  name: "Campaign name",
  name_required: "Enter a campaign name.",
  name_too_long: "Use %{max} characters or fewer.",
  save: "Save draft",
  saving: "Saving",
  saved: "Draft saved",
  loading_one: "Loading the campaign",
  load_one_error: "The campaign could not be loaded.",
  not_found: {
    title: "Campaign not found",
    description: "It does not exist, or you cannot see it.",
  },
  audience: {
    title: "Who gets it",
    selected:
      "%{smart_count} selected contact |||| %{smart_count} selected contacts",
    clear: "Clear selection",
    over_limit:
      "A campaign can have at most %{max} people. Select fewer contacts to save it.",
    left_out:
      "This campaign is past the draft stage, so its contacts stay as they are. Your change to the selection will not be saved.",
  },
  conflict: {
    created:
      "An earlier try already saved this campaign with other content. Your changes are still here.",
    keep: "Keep my changes",
    drop: "Use the saved version",
  },
  errors: {
    save: "The campaign could not be saved. Your changes are still here, so you can try again.",
    not_found: "This campaign no longer exists.",
    stale:
      "Someone else changed this campaign after you opened it. Your changes are still here.",
    limit: "This campaign has too many people.",
    status: "This campaign is finished, so it can no longer change.",
    account:
      "A sending inbox of this campaign is no longer connected. Choose another one.",
    agent: "An agent cannot make this change.",
    owner: "Only a teammate can create a campaign.",
    invalid: "The server refused this campaign. Check its name and try again.",
  },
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
  edit: "Modifier la campagne",
  show_list: "Toutes les campagnes",
  name: "Nom de la campagne",
  name_required: "Saisissez un nom de campagne.",
  name_too_long: "Utilisez %{max} caractères au maximum.",
  save: "Enregistrer le brouillon",
  saving: "Enregistrement",
  saved: "Brouillon enregistré",
  loading_one: "Chargement de la campagne",
  load_one_error: "La campagne n’a pas pu être chargée.",
  not_found: {
    title: "Campagne introuvable",
    description: "Elle n’existe pas, ou vous ne pouvez pas la voir.",
  },
  audience: {
    title: "Destinataires",
    selected:
      "%{smart_count} contact sélectionné |||| %{smart_count} contacts sélectionnés",
    clear: "Effacer la sélection",
    over_limit:
      "Une campagne compte au plus %{max} personnes. Sélectionnez moins de contacts pour l’enregistrer.",
    left_out:
      "Cette campagne n’est plus un brouillon, ses contacts restent donc inchangés. Votre modification de la sélection ne sera pas enregistrée.",
  },
  conflict: {
    created:
      "Un essai précédent a déjà enregistré cette campagne avec un autre contenu. Vos modifications sont toujours là.",
    keep: "Garder mes modifications",
    drop: "Utiliser la version enregistrée",
  },
  errors: {
    save: "La campagne n’a pas pu être enregistrée. Vos modifications sont toujours là, vous pouvez réessayer.",
    not_found: "Cette campagne n’existe plus.",
    stale:
      "Quelqu’un a modifié cette campagne après que vous l’avez ouverte. Vos modifications sont toujours là.",
    limit: "Cette campagne compte trop de personnes.",
    status: "Cette campagne est terminée et ne peut plus changer.",
    account:
      "Une boîte d’envoi de cette campagne n’est plus connectée. Choisissez-en une autre.",
    agent: "Un agent ne peut pas faire cette modification.",
    owner: "Seul un membre de l’équipe peut créer une campagne.",
    invalid:
      "Le serveur a refusé cette campagne. Vérifiez son nom et réessayez.",
  },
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
