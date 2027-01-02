import type { MessageSchema } from "./types";

const en = {
  title: "Companies",
  new: "New company",
  search: "Search companies",
  load_error: "Companies could not be loaded.",
  show: {
    load_error: "Company could not be loaded.",
    more_actions: "More company actions",
    new_deal: "New deal",
    sector_in_place: "%{sector} in %{place}",
    sizes: {
      1: "1 employee",
      10: "2 to 9 employees",
      50: "10 to 49 employees",
      250: "50 to 249 employees",
      500: "250 or more employees",
    },
    tabs: {
      overview: "Overview",
      contacts: "Contacts %{count}",
      deals: "Deals %{count}",
      activity: "Activity",
      files: "Files %{count}",
    },
  },
  contacts: {
    table_label: "Contacts at %{name}",
    name: "Name",
    status: "Status",
    last_activity: "Last activity",
    today: "Today",
    view_all: "View all contacts (%{total})",
    empty_description: "Add the first person who works here.",
    reach_error: "Reach could not be loaded.",
    reach: {
      title: "Reach",
      direct: "Direct",
      shared: "Shared office",
      blocked: "Do not contact",
      none: "No channel",
    },
  },
  deals: {
    empty: "No deals yet.",
    view_all: "View all deals (%{total})",
    expected: "expected %{date}",
    signed: "signed %{date}",
    onboarded: "onboarded %{date}",
    in_use_since: "in use since %{date}",
  },
  files: {
    table_label: "Files for %{name}",
    columns: {
      file: "File",
      status: "Status",
      deal: "Deal",
      attached: "Attached",
      actions: "Actions",
    },
    types: {
      document: "Google Docs",
      spreadsheet: "Google Sheets",
      presentation: "Google Slides",
      folder: "Folder",
      pdf: "PDF",
      other: "File",
    },
    agreement: {
      draft: "Draft",
      waiting: "Waiting for signature",
      signed: "Signed",
    },
    load_error: "Files could not be loaded.",
    remove: {
      action: "Remove %{name} from the CRM",
      title: "Remove from the CRM? The file stays in Google Drive.",
      confirm: "Remove",
      success: "Removed from the CRM. The file stays in Google Drive.",
      already_removed: "This file was already removed from the CRM.",
      forbidden: "You cannot remove files from the CRM.",
      failed: "The file could not be removed. Try again.",
    },
    empty: {
      title: "No files yet",
      description:
        "Files stay in Google Drive. The CRM keeps only a link to each one.",
    },
    drive: {
      attach: "Attach from Drive",
      attached: "File attached",
      open_settings: "Open Google settings",
      not_connected: "Google Drive is not connected.",
      status_error: "Your Google Drive connection could not be checked.",
      dialog: {
        title: "Attach this file?",
        description:
          "The CRM keeps a link to the file. Google decides who can open it.",
        deal: "Deal (optional)",
        no_deal: "No deal",
        submit: "Attach",
      },
      folder: {
        title: "Drive folder",
        open: "Open in Drive",
        description: "The CRM sees only this folder and files you attach.",
        none: "This company has no Drive folder yet.",
        create: "Create folder",
        created: "Drive folder created",
        load_error: "The Drive folder could not be loaded.",
      },
      errors: {
        picker: "Google's file picker could not be opened. Try again.",
        attach: "The file could not be attached. Try again.",
        create_folder: "The folder could not be created. Try again.",
        file_unavailable: "You cannot open this file in Google Drive.",
        link_refused: "This file has no Google Drive link.",
        folder_pending: "A teammate is already creating this folder.",
        reconnect: "Google Drive needs to be connected again.",
      },
    },
  },
  vendor: {
    not_known: "We do not know who handles their billing or NSA disputes.",
    add: "Add what you know",
    dialog: {
      vendor: "Vendor",
      type: "Type",
      date: "Date",
      no_match: "No RCM company has this name. We save it as you typed it.",
      use_value: 'Use "%{value}"',
      clear: "Clear",
      handles: {
        billing: "Billing",
        nsa_disputes: "NSA disputes",
        both: "Billing and NSA disputes",
      },
      source: {
        call: "Call",
        email: "Email",
        meeting: "Meeting",
        website: "Their website",
      },
      saved: "Current vendor saved",
      text_refused: "Not saved: leave out patient and claim details.",
      save_error: "The current vendor could not be saved. Try again.",
    },
  },
  providers_using: {
    title: "Providers we think use them",
    description:
      "Taken from what we recorded on each provider. It does not change this company or its deals.",
    show_all: "Show all",
  },
  details: {
    title: "Details",
    phone: "Phone",
    added: "Added",
  },
  about: {
    title: "About",
  },
  totals: {
    both: "%{providers} and %{rcm}",
    providers: "%{smart_count} provider |||| %{smart_count} providers",
    rcm: "%{smart_count} RCM company |||| %{smart_count} RCM companies",
  },
  types: {
    label: "Company type",
    all: "All",
    provider: "Providers",
    rcm: "RCM companies",
  },
  sort: {
    label: "Sort by: %{field}",
    fields: {
      name: "Name",
      created_at: "Date added",
      nb_contacts: "Contacts",
    },
  },
  table: {
    company: "Company",
    location: "Location",
    vendor_does_not_apply: "Does not apply",
  },
  pager: {
    range:
      "%{from} to %{to} of %{smart_count} company |||| %{from} to %{to} of %{smart_count} companies",
    previous: "Previous",
    next: "Next",
  },
  empty: {
    title: "No companies yet",
    description: "Import a list or add the first company by hand.",
  },
  no_match: {
    title: "No companies match these filters",
    description: "Remove a filter to see more companies.",
    clear: "Clear filters",
  },
  filters: {
    title: "Filter companies",
    label: "Companies tools",
    any_vendor: "Any vendor",
    any_sector: "Any sector",
    sizes: {
      1: "1 employee",
      10: "2 to 9",
      50: "10 to 49",
      250: "50 to 249",
      500: "250 or more",
    },
  },
  recent_activity: {
    title: "Recent activity",
    empty_description: "Notes, emails and calls with this company appear here.",
  },
  timeline: {
    title: "Activity",
    filter_label: "Filter the activity",
    actions: {
      sent_email_about: "sent an email to %{contact}",
      sent_text_about: "sent a text to %{contact}",
      called_about: "called %{contact}",
      met_about: "had a meeting with %{contact}",
      added_note_about: "added a note about %{contact}",
      prepared_draft_about: "prepared a draft for %{contact}",
      added_deal_note: "added a note about the deal %{deal}",
      added_company: "added the company",
    },
    shared_inbox: "Shared inbox",
    incoming_text: "Incoming text",
    loading: "Loading the activity",
    load_error: "The activity could not be loaded.",
    empty: "No activity yet",
    empty_description:
      "Notes, emails, calls, drafts and deals with this company appear here.",
  },
} as const;

const fr = {
  title: "Entreprises",
  new: "Nouvelle entreprise",
  search: "Rechercher des entreprises",
  load_error: "Impossible de charger les entreprises.",
  show: {
    load_error: "Impossible de charger l'entreprise.",
    more_actions: "Autres actions sur l'entreprise",
    new_deal: "Nouvelle affaire",
    sector_in_place: "%{sector} à %{place}",
    sizes: {
      1: "1 employé",
      10: "2 à 9 employés",
      50: "10 à 49 employés",
      250: "50 à 249 employés",
      500: "250 employés ou plus",
    },
    tabs: {
      overview: "Vue d'ensemble",
      contacts: "Contacts %{count}",
      deals: "Affaires %{count}",
      activity: "Activité",
      files: "Fichiers %{count}",
    },
  },
  contacts: {
    table_label: "Contacts de %{name}",
    name: "Nom",
    status: "Statut",
    last_activity: "Dernière activité",
    today: "Aujourd'hui",
    view_all: "Voir tous les contacts (%{total})",
    empty_description: "Ajoutez la première personne qui travaille ici.",
    reach_error: "Impossible de charger les accès aux contacts.",
    reach: {
      title: "Accès",
      direct: "Direct",
      shared: "Cabinet partagé",
      blocked: "Ne pas contacter",
      none: "Aucun canal",
    },
  },
  deals: {
    empty: "Aucune affaire pour le moment.",
    view_all: "Voir toutes les affaires (%{total})",
    expected: "prévue le %{date}",
    signed: "signée le %{date}",
    onboarded: "intégrée le %{date}",
    in_use_since: "utilisée depuis le %{date}",
  },
  files: {
    table_label: "Fichiers de %{name}",
    columns: {
      file: "Fichier",
      status: "Statut",
      deal: "Affaire",
      attached: "Ajouté",
      actions: "Actions",
    },
    types: {
      document: "Google Docs",
      spreadsheet: "Google Sheets",
      presentation: "Google Slides",
      folder: "Dossier",
      pdf: "PDF",
      other: "Fichier",
    },
    agreement: {
      draft: "Brouillon",
      waiting: "En attente de signature",
      signed: "Signé",
    },
    load_error: "Impossible de charger les fichiers.",
    remove: {
      action: "Retirer %{name} du CRM",
      title: "Retirer du CRM ? Le fichier reste dans Google Drive.",
      confirm: "Retirer",
      success: "Retiré du CRM. Le fichier reste dans Google Drive.",
      already_removed: "Ce fichier a déjà été retiré du CRM.",
      forbidden: "Vous ne pouvez pas retirer de fichiers du CRM.",
      failed: "Impossible de retirer le fichier. Réessayez.",
    },
    empty: {
      title: "Aucun fichier pour le moment",
      description:
        "Les fichiers restent dans Google Drive. Le CRM ne garde qu'un lien vers chacun.",
    },
    drive: {
      attach: "Joindre depuis Drive",
      attached: "Fichier joint",
      open_settings: "Ouvrir les réglages Google",
      not_connected: "Google Drive n'est pas connecté.",
      status_error: "Impossible de vérifier votre connexion à Google Drive.",
      dialog: {
        title: "Joindre ce fichier ?",
        description:
          "Le CRM garde un lien vers le fichier. Google décide qui peut l'ouvrir.",
        deal: "Affaire (facultatif)",
        no_deal: "Aucune affaire",
        submit: "Joindre",
      },
      folder: {
        title: "Dossier Drive",
        open: "Ouvrir dans Drive",
        description:
          "Le CRM ne voit que ce dossier et les fichiers que vous joignez.",
        none: "Cette entreprise n'a pas encore de dossier Drive.",
        create: "Créer le dossier",
        created: "Dossier Drive créé",
        load_error: "Impossible de charger le dossier Drive.",
      },
      errors: {
        picker:
          "Impossible d'ouvrir le sélecteur de fichiers Google. Réessayez.",
        attach: "Impossible de joindre le fichier. Réessayez.",
        create_folder: "Impossible de créer le dossier. Réessayez.",
        file_unavailable:
          "Vous ne pouvez pas ouvrir ce fichier dans Google Drive.",
        link_refused: "Ce fichier n'a pas de lien Google Drive.",
        folder_pending: "Un membre de l'équipe crée déjà ce dossier.",
        reconnect: "Google Drive doit être reconnecté.",
      },
    },
  },
  vendor: {
    not_known:
      "Nous ne savons pas qui gère leur facturation ou leurs litiges NSA.",
    add: "Ajouter ce que vous savez",
    dialog: {
      vendor: "Prestataire",
      type: "Type",
      date: "Date",
      no_match:
        "Aucune société RCM ne porte ce nom. Il sera enregistré tel quel.",
      use_value: "Utiliser « %{value} »",
      clear: "Effacer",
      handles: {
        billing: "Facturation",
        nsa_disputes: "Litiges NSA",
        both: "Facturation et litiges NSA",
      },
      source: {
        call: "Appel",
        email: "E-mail",
        meeting: "Réunion",
        website: "Leur site web",
      },
      saved: "Prestataire actuel enregistré",
      text_refused:
        "Non enregistré : retirez les détails de patient et de dossier.",
      save_error: "Impossible d'enregistrer le prestataire actuel. Réessayez.",
    },
  },
  providers_using: {
    title: "Prestataires de soins qui, selon nous, font appel à eux",
    description:
      "Informations notées sur chaque prestataire de soins. Cela ne change ni cette entreprise ni ses affaires.",
    show_all: "Tout afficher",
  },
  details: {
    title: "Détails",
    phone: "Téléphone",
    added: "Ajoutée le",
  },
  about: {
    title: "À propos",
  },
  totals: {
    both: "%{providers} et %{rcm}",
    providers:
      "%{smart_count} prestataire de soins |||| %{smart_count} prestataires de soins",
    rcm: "%{smart_count} société RCM |||| %{smart_count} sociétés RCM",
  },
  types: {
    label: "Type d'entreprise",
    all: "Toutes",
    provider: "Prestataires de soins",
    rcm: "Sociétés RCM",
  },
  sort: {
    label: "Trier par : %{field}",
    fields: {
      name: "Nom",
      created_at: "Date d'ajout",
      nb_contacts: "Contacts",
    },
  },
  table: {
    company: "Entreprise",
    location: "Lieu",
    vendor_does_not_apply: "Sans objet",
  },
  pager: {
    range:
      "%{from} à %{to} sur %{smart_count} entreprise |||| %{from} à %{to} sur %{smart_count} entreprises",
    previous: "Précédent",
    next: "Suivant",
  },
  empty: {
    title: "Aucune entreprise pour le moment",
    description: "Importez une liste ou ajoutez la première entreprise.",
  },
  no_match: {
    title: "Aucune entreprise ne correspond à ces filtres",
    description: "Retirez un filtre pour voir plus d'entreprises.",
    clear: "Effacer les filtres",
  },
  filters: {
    title: "Filtrer les entreprises",
    label: "Outils des entreprises",
    any_vendor: "Tous les prestataires",
    any_sector: "Tous les secteurs",
    sizes: {
      1: "1 employé",
      10: "2 à 9",
      50: "10 à 49",
      250: "50 à 249",
      500: "250 ou plus",
    },
  },
  recent_activity: {
    title: "Activité récente",
    empty_description:
      "Les notes, e-mails et appels avec cette entreprise apparaissent ici.",
  },
  timeline: {
    title: "Activité",
    filter_label: "Filtrer l'activité",
    actions: {
      sent_email_about: "a envoyé un e-mail à %{contact}",
      sent_text_about: "a envoyé un SMS à %{contact}",
      called_about: "a appelé %{contact}",
      met_about: "a eu un rendez-vous avec %{contact}",
      added_note_about: "a ajouté une note sur %{contact}",
      prepared_draft_about: "a préparé un brouillon pour %{contact}",
      added_deal_note: "a ajouté une note sur l'affaire %{deal}",
      added_company: "a ajouté l'entreprise",
    },
    shared_inbox: "Boîte partagée",
    incoming_text: "SMS reçu",
    loading: "Chargement de l'activité",
    load_error: "L'activité n'a pas pu être chargée.",
    empty: "Aucune activité pour le moment",
    empty_description:
      "Les notes, e-mails, appels, brouillons et affaires de cette entreprise apparaissent ici.",
  },
} satisfies MessageSchema<typeof en>;

export const companiesMessages = { en, fr };
