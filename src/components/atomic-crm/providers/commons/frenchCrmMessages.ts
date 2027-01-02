import type { CrmMessages } from "./englishCrmMessages";
import { areaMessagesFr } from "./messages";
import { accessMessages } from "./messages/access";
import { activityMessages } from "./messages/activity";
import { sideSectionMessages } from "./messages/sideSection";

export const frenchCrmMessages = {
  resources: {
    companies: {
      name: "Entreprise |||| Entreprises",
      forcedCaseName: "Entreprise",
      fields: {
        name: "Nom de l'entreprise",
        website: "Site web",
        linkedin_url: "LinkedIn",
        phone_number: "Numéro de téléphone",
        created_at: "Date de création",
        nb_contacts: "Nombre de contacts",
        revenue: "Chiffre d'affaires",
        sector: "Secteur",
        size: "Taille",
        tax_identifier: "Identifiant fiscal",
        address: "Adresse",
        city: "Ville",
        zipcode: "Code postal",
        state_abbr: "État",
        country: "Pays",
        description: "Description",
        context_links: "URLs de contexte",
        sales_id: "Responsable de compte",
        company_type: "Type",
        vendor_arrangement: "Organisation",
        vendor_name: "Nom du prestataire",
        vendor_type: "Type de prestataire",
        vendor_company_id: "Prestataire dans le CRM",
        vendor_handles: "Prend en charge",
        vendor_known: "Ce que nous savons",
        vendor_source: "Comment nous l'avons appris",
        vendor_learned_on: "Date de l'information",
        vendor_recorded_by: "Enregistré par",
      },
      empty: {
        description: "Il semble que la liste de vos entreprises soit vide.",
        title: "Aucune entreprise trouvée",
      },
      import: {
        title: "Importer des entreprises",
      },
      field_categories: {
        contact: "Coordonnées",
        additional_info: "Informations supplémentaires",
        address: "Adresse",
        context: "Contexte",
      },
      action: {
        create: "Créer une entreprise",
        edit: "Modifier l'entreprise",
        show: "Afficher l'entreprise",
      },
      added_on: "Ajoutée le %{date}",
      followed_by: "Suivie par %{name}",
      followed_by_you: "Suivie par vous",
      sizes: {
        one_employee: "1 employé",
        two_to_nine_employees: "2-9 employés",
        ten_to_forty_nine_employees: "10-49 employés",
        fifty_to_two_hundred_forty_nine_employees: "50-249 employés",
        two_hundred_fifty_or_more_employees: "250 employés ou plus",
      },
      company_types: {
        provider: "Prestataire de soins",
        rcm: "Société RCM",
      },
      vendor_arrangements: {
        not_known: "Inconnue",
        in_house: "En interne",
        outside_vendor: "Prestataire externe",
      },
      vendor_types: {
        law_firm: "Cabinet d'avocats",
        rcm_company: "Société RCM",
        billing_company: "Société de facturation",
        other: "Autre",
      },
      vendor: {
        title: "Prestataire actuel",
        description:
          "Pour notre propre contexte. Rien n'est connecté à ce prestataire.",
        learned_on: "Appris le %{date}",
        learned_on_by: "Appris le %{date} par %{name}",
        clear: "Effacer les informations du prestataire",
        clear_before_rcm:
          "Effacez les informations du prestataire avant de transformer cette entreprise en société RCM.",
      },
      billing_links: {
        title: "Relations de facturation",
        description:
          "Sociétés qui facturent pour ce compte et cabinets pour lesquels ce compte facture.",
        loading: "Chargement des relations de facturation",
        load_error: "Impossible de charger les relations de facturation.",
        billing_firms: "Sociétés de facturation / RCM",
        billing_firms_empty: "Aucune société de facturation ou RCM liée.",
        client_practices: "Cabinets clients",
        client_practices_empty: "Aucun cabinet client lié.",
        direction: "Ajouter en tant que",
        billing_firm: "Société de facturation / RCM",
        client_practice: "Cabinet client",
        select_company: "Sélectionner une entreprise",
        search_company: "Rechercher une entreprise",
        companies_empty: "Aucune entreprise à lier.",
        companies_error: "Impossible de charger les entreprises.",
        link: "Lier",
        unlink: "Délier",
        unlink_company: "Délier %{name}",
      },
      autocomplete: {
        create_error:
          "Une erreur s'est produite lors de la création de l'entreprise",
        create_item: "Créer %{item}",
        create_label: "Commencez à taper pour créer une nouvelle entreprise",
      },
    },
    contacts: {
      name: "Contact |||| Contacts",
      forcedCaseName: "Contact",
      field_categories: {
        background_info: "Informations complémentaires",
        personal_info: "Informations personnelles",
      },
      fields: {
        first_name: "Prénom",
        last_name: "Nom",
        last_seen: "Dernière activité",
        title: "Titre",
        company_id: "Entreprise",
        email_jsonb: "Adresses e-mail",
        email: "E-mail",
        phone_jsonb: "Numéros de téléphone",
        phone_number: "Numéro de téléphone",
        linkedin_url: "URL LinkedIn",
        background: "Informations de contexte",
        has_newsletter: "Abonné à la newsletter",
        sales_id: "Responsable de compte",
        gender: "Genre",
        avatar: "Photo",
      },
      action: {
        add: "Ajouter un contact",
        add_first: "Ajoutez votre premier contact",
        create: "Créer un contact",
        edit: "Modifier le contact",
        export_vcard: "Exporter en vCard",
        new: "Nouveau contact",
        show: "Afficher le contact",
      },
      autocomplete: {
        create_item: "Créer %{item}",
        create_label: "Saisissez du texte pour créer un contact",
      },
      background: {
        last_activity_on: "Dernière activité le %{date}",
        added_on: "Ajouté le %{date}",
        status_none: "Aucun",
      },
      position_at: "%{title} chez",
      position_at_company: "%{title} chez %{company}",
      empty: {
        description: "Il semble que votre liste de contacts soit vide.",
        title: "Aucun contact trouvé",
      },
      import: {
        title: "Importer des contacts",
      },
      inputs: {
        genders: {
          male: "Monsieur",
          female: "Madame",
          nonbinary: "Indéterminé",
        },
        personal_info_types: {
          work: "Pro",
          home: "Perso",
          other: "Autre",
        },
      },
      list: {
        error_loading: "Erreur lors du chargement des contacts",
      },
      show: {
        error_loading: "Erreur lors du chargement du contact",
      },
      bulk_tag: {
        action: "Ajouter une étiquette",
        back: "Retour aux étiquettes",
        create_description:
          "Créez une nouvelle étiquette et appliquez-la aux contacts sélectionnés.",
        description:
          "Choisissez une étiquette existante ou créez-en une pour les contacts sélectionnés.",
        empty:
          "Aucune étiquette pour le moment. Créez-en une pour étiqueter les contacts sélectionnés.",
        error: "Impossible d'ajouter l'étiquette aux contacts",
        removed:
          "Étiquette retirée de %{smart_count} contact |||| Étiquette retirée de %{smart_count} contacts",
        success:
          "Étiquette ajoutée à %{smart_count} contact |||| Étiquette ajoutée à %{smart_count} contacts",
        title: "Ajouter une étiquette aux contacts",
      },
      merge: {
        action: "Fusionner avec un autre contact",
        confirm: "Fusionner les contacts",
        current_contact: "Contact actuel (sera supprimé)",
        description: "Fusionnez ce contact avec un autre.",
        error: "Échec de la fusion des contacts",
        merging: "Fusion...",
        no_additional_data: "Aucune donnée supplémentaire à fusionner",
        success: "Contacts fusionnés avec succès",
        target_contact: "Contact cible (sera conservé)",
        title: "Fusionner les contacts",
        warning_description:
          "Toutes les données seront transférées au deuxième contact. Cette action ne peut pas être annulée.",
        warning_title: "Avertissement : opération destructrice",
        what_will_be_merged: "Ce qui sera fusionné :",
      },
      filters: {
        before_last_month: "Avant le mois dernier",
        before_this_month: "Avant ce mois-ci",
        before_this_week: "Avant cette semaine",
        contactability: "Joignabilité",
        contactable: "Joignable",
        not_contactable: "Non joignable",
        practice: "Cabinet",
        specialty: "Spécialité",
        managed_by_me: "Géré par moi",
        this_week: "Cette semaine",
        today: "Aujourd'hui",
        tags: "Étiquettes",
        tasks: "Tâches",
        unassigned: "Non attribué",
      },
      channels: {
        empty:
          "Aucun e-mail ni numéro de téléphone. Vous pouvez enregistrer sans.",
        invalid: {
          email: "Saisissez une adresse e-mail valide.",
          phone: "Saisissez un numéro de téléphone de 7 à 20 chiffres.",
          company:
            "Choisissez une entreprise avant d’ajouter ses coordonnées partagées.",
        },
        email: { add: "Ajouter un e-mail", remove: "Supprimer l’e-mail" },
        phone: {
          add: "Ajouter un téléphone",
          remove: "Supprimer le téléphone",
        },
        saved: "E-mails et numéros de téléphone enregistrés",
        scope: {
          label: "Type",
          direct: "Direct",
          shared: "Cabinet partagé",
        },
        to_add: "Nouveaux e-mails et numéros de téléphone",
      },
      conflict: {
        title:
          "Quelqu’un d’autre a modifié ce contact. Rien n’a été enregistré et votre saisie est conservée.",
        loading: "Chargement des dernières valeurs",
        load_error: "Impossible de charger les dernières valeurs.",
        merged:
          "Les champs que vous n’avez pas modifiés affichent les dernières valeurs. Vérifiez-les, puis enregistrez à nouveau.",
        both_changed:
          "Vous avez tous deux modifié ces champs. L’enregistrement remplacera ces valeurs par les vôtres :",
        tags_added: "Étiquettes ajoutées par quelqu’un d’autre : %{tags}",
        tags_removed: "Étiquettes retirées par quelqu’un d’autre : %{tags}",
        blank: "Vide",
      },
      outreach: {
        agent_session:
          "Les sessions agent ne peuvent contacter personne. Un membre de l’équipe doit le faire.",
        checking: "Vérification des restrictions de contact",
        empty: "Aucun email ni numéro de téléphone enregistré.",
        load_error:
          "Impossible de charger les restrictions de contact : les liens de contact sont désactivés.",
        practice_channels: "Partagés par le cabinet",
        reach: "Joindre",
        main_line: "Ligne principale du cabinet",
        read_by_several: "Lu par plusieurs personnes",
        reasons: {
          requested:
            "Ne pas contacter : cette personne a demandé à ne pas être contactée.",
          dispute:
            "Ne pas contacter : un litige est en cours avec cette personne.",
          legal: "Ne pas contacter : restriction légale.",
          source_flag: "Ne pas contacter : signalé dans la source importée.",
          unsubscribe:
            "Ne pas contacter : cette personne s'est désabonnée d'une campagne.",
        },
        channel: {
          channel_restricted:
            "Restreint : cette adresse atteint aussi une personne à ne pas contacter.",
          channel_unreachable:
            "Retirée ou inutilisable pour une prise de contact.",
          unresolved_shared_address:
            "Adresse partagée non résolue : une réponse ne peut pas être attribuée à une seule personne.",
        },
        drafts: {
          title: "Brouillons de prise de contact",
          loading: "Chargement des brouillons",
          load_error: "Impossible de charger les brouillons.",
          empty: "Aucun brouillon pour le moment.",
          no_address:
            "Ajoutez une adresse email ou un numéro de téléphone pour rédiger un brouillon.",
          agent_session:
            "Les sessions agent peuvent préparer des brouillons, mais ni les approuver ni les envoyer.",
          compose: "Rédiger un brouillon",
          edit: "Modifier le brouillon",
          edit_version: "Modifier le brouillon v%{version}",
          version: "v%{version}",
          version_label: "Version %{version}",
          open_in_approvals: "Ouvrir dans les approbations",
          state: {
            pending: "En attente d’approbation",
            approved: "Approuvé",
            rejected: "Refusé",
          },
          from: "De",
          from_loading: "Vérification de votre boîte mail",
          from_error:
            "Impossible de vérifier votre boîte mail. Vous pouvez tout de même enregistrer ce brouillon.",
          no_inbox: "Aucune boîte mail n’est connectée.",
          connect_google: "Connecter Google",
          inbox_kept:
            "Ce brouillon garde la boîte mail de sa dernière version.",
          to: "À",
          address_missing:
            "Cette adresse n’est plus disponible. Votre texte est conservé tant que cette fenêtre est ouverte. Choisissez une autre adresse, ou ajoutez-en une au contact dans un autre onglet.",
          scope: {
            direct: "Directe",
            shared: "Partagée par le cabinet",
          },
          subject: "Objet",
          body: "Message",
          other_recipients:
            "%{smart_count} autre personne figure sur ce brouillon. |||| %{smart_count} autres personnes figurent sur ce brouillon.",
          blocked_title: "Pourquoi l’envoi est bloqué",
          blocks: {
            unchecked: "Les restrictions de contact ne sont pas confirmées.",
            pending:
              "En attente d’approbation : un approbateur désigné doit décider.",
            rejected:
              "Refusé : modifiez le brouillon pour demander une nouvelle décision.",
            invalidated:
              "L’approbation de la v%{version} ne s’applique plus. Cette version demande une nouvelle décision.",
            delivery_off:
              "L’envoi est désactivé : les brouillons sont enregistrés, jamais envoyés.",
          },
          compose_help:
            "Rédigez le brouillon, puis relisez-le avant de l’enregistrer.",
          approved_help:
            "La v%{version} est approuvée. Vos changements créent une nouvelle version qui demande une nouvelle décision.",
          review: "Relire le brouillon",
          review_title: "Relire le brouillon exact",
          review_help:
            "Vérifiez l’adresse et le texte. L’enregistrement n’envoie rien.",
          back: "Revenir à la modification",
          save: "Enregistrer le brouillon",
          save_version: "Enregistrer en v%{version}",
          saved: "Brouillon enregistré en v%{version}",
        },
        draft_errors: {
          invalid:
            "Non enregistré : vérifiez chaque adresse et retirez les informations de patient ou de litige, les emails cités et les pièces jointes.",
          stale_revision:
            "Non enregistré : ce brouillon a une version plus récente. Rechargez-le avant de le modifier.",
          unchanged:
            "Non enregistré : le brouillon a déjà exactement ce contenu.",
          not_found: "Ce brouillon n’existe plus, ou vous n’y avez pas accès.",
          unknown: "Impossible d’enregistrer le brouillon. Réessayez.",
        },
      },
      prospects: {
        all: "Tous",
        call: "Appeler",
        clear_filters: "Effacer la recherche et les filtres",
        cohort: "Cohorte",
        count: "%{smart_count} prospect |||| %{smart_count} prospects",
        email: "Email",
        priority: "Prioritaires",
      },
    },
    deals: {
      name: "Affaire |||| Affaires",
      fields: {
        name: "Nom",
        description: "Description",
        company_id: "Entreprise",
        contact_ids: "Contacts",
        categories: "Catégories",
        amount: "Estimation annuelle",
        fee_percent: "Honoraires, % des dossiers gagnés",
        term_months: "Durée",
        cases_per_month: "Dossiers par mois",
        win_rate_percent: "Taux de réussite (%)",
        average_award: "Indemnité moyenne",
        expected_closing_date: "Date de clôture prévue",
        stage: "Étape",
        signed_on: "Signée le",
        signature_evidence: "Preuve de signature",
        lost_reason: "Motif de la perte",
        onboarded_on: "Intégration le",
        first_used_on: "Première utilisation le",
        sales_id: "Responsable de compte",
      },
      action: {
        create: "Créer une affaire",
      },
      archived: {
        action: "Archiver",
        error: "Erreur : affaire non archivée",
        list_title: "Affaires archivées",
        success: "Affaire archivée",
        title: "Affaire archivée",
      },
      moved: {
        error: "Erreur : affaire non déplacée",
        needs_evidence:
          "Affaire non déplacée : ouvrez l'affaire, puis utilisez « Marquer comme gagnée » avec une date et une preuve de signature, ou « Marquer comme perdue » avec un motif",
        not_allowed:
          "Affaire non déplacée : une affaire ne peut pas revenir à une étape précédente ni être rouverte après sa clôture",
      },
      unarchived: {
        action: "Renvoyer au tableau",
        error: "Erreur : affaire non désarchivée",
        success: "Affaire désarchivée",
      },
      updated: "Affaire mise à jour",
      empty: {
        before_create: "avant de créer une affaire.",
        description: "Il semble que votre liste d'affaires soit vide.",
        title: "Aucune affaire trouvée",
      },
      import: {
        title: "Importer des affaires",
      },
      invalid_date: "Date invalide",
      validation: {
        whole_number: "Doit être un nombre entier",
        two_decimals: "Deux décimales au maximum",
        estimate_refused:
          "Non enregistrée : les honoraires et le taux de réussite doivent être compris entre 0 et 100, la durée doit être d'au moins un mois et aucun nombre ne peut être négatif.",
      },
      no_closing_date: "Aucune date de clôture",
      deal_count: "%{smart_count} affaire |||| %{smart_count} affaires",
      partial_deal_count:
        "%{smart_count} affaire affichée |||| %{smart_count} affaires affichées",
      truncated:
        "%{loaded} affaires affichées sur %{total}. Les nombres et montants par étape ne couvrent que les affaires affichées. Filtrez le tableau pour trouver les autres.",
      load_error: "Impossible de charger les affaires.",
      stage_actions: {
        start_discussion: "Passer en discussion",
        mark_won: "Marquer comme gagnée",
        mark_lost: "Marquer comme perdue",
        signature_date: "Date de signature",
        evidence_placeholder:
          "Où l'accord signé est conservé. N'indiquez aucun détail de patient, de dossier ou d'e-mail.",
        reason_placeholder:
          "Un motif court. N'indiquez aucun détail de patient, de dossier ou d'e-mail.",
        invalid_date: "Saisissez une date comme 30 déc. 2026",
        future_date: "La date de signature ne peut pas être dans le futur",
        updated: "Étape mise à jour",
        edit_help: "Changez l'étape depuis la page de l'affaire.",
        errors: {
          close_evidence:
            "Non enregistré : la date ou le texte n'a pas été accepté. Indiquez une date de signature au plus tard aujourd'hui et un texte court, sans détails de patient, de dossier ou d'e-mail.",
          stage_conflict:
            "Non enregistré : l'étape vient de changer. Rechargez la page pour la voir.",
          closed:
            "Non enregistré : cette affaire est déjà clôturée. Rechargez la page pour voir son étape actuelle.",
          stage_transition:
            "Non enregistré : l'affaire ne peut pas passer à cette étape. Rechargez la page pour voir son étape actuelle.",
          not_found: "Non enregistré : cette affaire n'existe plus.",
          unknown: "L'étape n'a pas pu être enregistrée. Réessayez.",
        },
      },
      participants: {
        title: "Participants",
        empty: "Aucun participant pour l'instant.",
        load_error: "Impossible de charger les participants.",
        select_label: "Ajouter une personne de ce cabinet",
        select_placeholder: "Sélectionnez un contact",
        add: "Ajouter le participant",
        help: "Si cette personne a déjà sa propre affaire en cours pour ce cabinet, elle est fusionnée dans celle-ci.",
        nobody_left: "Il n'y a personne d'autre à ajouter dans ce cabinet.",
        added: "Participant ajouté",
        errors: {
          move_required:
            "Non ajouté : ce contact a plusieurs affaires en cours pour ce cabinet. Clôturez ou archivez d'abord celles en trop.",
          not_open:
            "Non ajouté : l'une des affaires est clôturée ou archivée. Rechargez la page pour voir son étape actuelle.",
          date_conflict:
            "Non ajouté : les deux affaires ont des dates d'intégration ou de première utilisation différentes.",
          already_moved:
            "Non ajouté : l'affaire de ce contact vient de changer. Rechargez la page et réessayez.",
          unknown: "Le participant n'a pas pu être ajouté. Réessayez.",
        },
      },
    },
    notes: {
      name: "Note |||| Notes",
      forcedCaseName: "Note",
      fields: {
        status: "Statut",
        date: "Date",
        attachments: "Pièces jointes",
        contact_id: "Contact",
        deal_id: "Affaire",
      },
      action: {
        add: "Ajouter une note",
        add_first: "Ajoutez votre première note",
        delete: "Supprimer la note",
        edit: "Modifier la note",
        update: "Mettre à jour la note",
        add_this: "Ajouter cette note",
      },
      sheet: {
        create: "Créer une note",
        create_for: "Créer une note pour %{name}",
        edit: "Modifier la note",
        edit_for: "Modifier la note pour %{name}",
      },
      deleted: "Note supprimée",
      empty: "Aucune note pour l'instant",
      author_added: "%{name} a ajouté une note",
      you_added: "Vous avez ajouté une note",
      me: "Moi",
      list: {
        error_loading: "Erreur lors du chargement des notes",
      },
      note_for_contact: "Note pour %{name}",
      stepper: {
        hint: "Accédez à une page de contact et ajoutez une note",
      },
      added: "Note ajoutée",
      inputs: {
        add_note: "Ajouter une note",
        options_hint: "(joindre des fichiers ou modifier les détails)",
        show_options: "Afficher les options",
      },
      actions: {
        attach_document: "Joindre un document",
      },
      validation: {
        note_or_attachment_required: "Une note ou une pièce jointe est requise",
      },
    },
    sales: {
      name: "Utilisateur |||| Utilisateurs",
      fields: {
        first_name: "Prénom",
        last_name: "Nom",
        email: "E-mail",
        secondary_email: "E-mail secondaire",
        secondary_emails: "E-mails secondaires",
        administrator: "Admin",
        disabled: "Désactivé",
      },
      create: {
        error:
          "Une erreur s'est produite lors de la création de l'utilisateur.",
        success:
          "Utilisateur créé. Ils recevront prochainement un email pour définir leur mot de passe.",
        title: "Créer un nouvel utilisateur",
      },
      edit: {
        error: "Une erreur s'est produite. Veuillez réessayer.",
        record_not_found: "Enregistrement introuvable",
        success: "Utilisateur mis à jour avec succès",
        title: "Modifier %{name}",
      },
      action: {
        new: "Nouvel utilisateur",
      },
    },
    tasks: {
      name: "Tâche |||| Tâches",
      forcedCaseName: "Tâche",
      fields: {
        text: "Description",
        due_date: "Date d'échéance",
        type: "Type",
        contact_id: "Contact",
        due_short: "échéance",
      },
      action: {
        add: "Ajouter une tâche",
        create: "Créer une tâche",
        edit: "Modifier la tâche",
      },
      actions: {
        postpone_next_week: "Reporter à la semaine prochaine",
        postpone_tomorrow: "Reporter à demain",
        title: "Actions de tâche",
      },
      added: "Tâche ajoutée",
      deleted: "Tâche supprimée avec succès",
      dialog: {
        create: "Créer une tâche",
        create_for: "Créer une tâche pour %{name}",
      },
      sheet: {
        edit: "Modifier la tâche",
        edit_for: "Modifier la tâche pour %{name}",
      },
      empty: "Aucune tâche pour l'instant",
      filters: {
        completed: "Terminées",
        later: "Plus tard",
        overdue: "En retard",
        this_week: "Cette semaine",
        today: "Aujourd'hui",
        tomorrow: "Demain",
        with_pending: "Avec des tâches en attente",
      },
      regarding_contact: "(Concernant : %{name})",
      updated: "Tâche mise à jour",
    },
    tags: {
      name: "Étiquette |||| Étiquettes",
      action: {
        add: "Ajouter une étiquette",
        create: "Créer une nouvelle étiquette",
      },
      dialog: {
        color: "Couleur",
        create_title: "Créer une nouvelle étiquette",
        edit_title: "Modifier l'étiquette",
        name_label: "Nom de l'étiquette",
        name_placeholder: "Saisir le nom de l'étiquette",
      },
      empty: "Aucune étiquette pour le moment.",
    },
  },
  crm: {
    ...areaMessagesFr,
    sideSection: sideSectionMessages.fr,
    action: {
      reset_password: "Réinitialiser le mot de passe",
    },
    auth: {
      ...accessMessages.fr,
      access_denied:
        "Ce compte ne peut pas se connecter. Vérifiez votre adresse e-mail et votre mot de passe, ou demandez une invitation à un administrateur.",
      access_removed: "Votre accès à ce CRM a été supprimé.",
      first_name: "Prénom",
      last_name: "Nom",
      confirm_password: "Confirmer le mot de passe",
      confirmation_required:
        "Veuillez suivre le lien que nous venons de vous envoyer par email pour confirmer votre compte.",
      recovery_email_sent:
        "Si vous êtes un utilisateur enregistré, vous devriez recevoir prochainement un e-mail de récupération de mot de passe.",
      google_refused:
        "Ce compte Google ne peut pas se connecter. Utilisez votre compte aut0.io invité, ou demandez une invitation à un administrateur.",
      sign_in_failed: "Échec de la connexion.",
      sign_in_google: "Se connecter avec Google",
      sign_in_google_workspace: "Connectez-vous avec Google Workplace",
      signup: {
        create_account: "Créer un compte",
        create_first_user:
          "Créez le premier compte utilisateur pour terminer la configuration.",
        creating: "Création...",
        initial_user_created: "Utilisateur initial créé avec succès",
      },
      welcome_title: "Bienvenue sur aut0 CRM",
    },
    common: {
      account_manager: "Responsable de compte",
      activity: "Activité",
      added: "ajoutée",
      details: "Détails",
      last_activity_with_date: "dernière activité %{date}",
      load_more: "Charger plus",
      misc: "Divers",
      past: "Passé",
      read_more: "En savoir plus",
      retry: "Réessayer",
      show_less: "Afficher moins",
      task_count: "%{smart_count} tâche |||| %{smart_count} tâches",
      copied: "Copié !",
      copy: "Copier",
      loading: "Chargement...",
      me: "Moi",
    },
    changelog: {
      title: "Notes de version",
    },
    activity: {
      ...activityMessages.fr,
      added_company: "%{name} a ajouté l'entreprise",
      you_added_company: "Vous avez ajouté l'entreprise",
      added_contact: "%{name} a ajouté le contact",
      you_added_contact: "Vous avez ajouté le contact",
      added_note: "%{name} a ajouté une note sur",
      you_added_note: "Vous avez ajouté une note sur",
      added_note_about_deal: "%{name} a ajouté une note sur l'affaire",
      you_added_note_about_deal: "Vous avez ajouté une note sur l'affaire",
      added_deal: "%{name} a ajouté l'affaire",
      you_added_deal: "Vous avez ajouté l'affaire",
      at_company: "chez",
      to: "à",
      load_more: "Charger plus d'activité",
    },
    dashboard: {
      deals_pipeline: "Pipeline des affaires",
      latest_activity_error:
        "Erreur lors du chargement de la dernière activité",
      latest_notes: "Mes dernières notes",
      latest_notes_added_ago: "ajouté %{timeAgo}",
      stepper: {
        install: "Installer aut0 CRM",
        progress: "%{step}/3 terminé",
        whats_next: "Et ensuite ?",
      },
    },
    data_import: {
      button: "Importer un fichier CSV",
      complete:
        "Import terminé. %{importCount} enregistrements importés, %{errorCount} erreurs",
      csv_file: "Fichier CSV",
      error:
        "Échec de l'importation de ce fichier. Veuillez vous assurer que vous avez fourni un fichier CSV valide.",
      in_progress: "Import en cours…",
      progress:
        "%{importCount} / %{rowCount} enregistrements importés, avec %{errorCount} erreurs.",
      remaining_time: "Temps restant estimé :",
      resource: "Ressource",
      sample_download: "Télécharger un exemple CSV",
      sample_hint:
        "Voici un exemple de fichier CSV que vous pouvez utiliser comme modèle",
      start: "Démarrer l'import",
      stop: "Arrêter l'importation",
      stopped:
        "Import arrêté. %{importCount} enregistrements importés, %{errorCount} erreurs",
      title: "Importer des données",
    },
    header: {
      import_data: "Importer des données",
    },
    search: {
      title: "Rechercher",
      placeholder:
        "Rechercher un contact, une entreprise, une affaire, une tâche, une note...",
      hint: "Saisissez au moins %{min} caractères pour lancer la recherche",
      recent_contacts: "Consultés récemment",
      empty: "Aucun résultat",
      error:
        "La recherche est indisponible pour le moment. Veuillez réessayer.",
      untitled_result: "(sans titre)",
      show_more: "Afficher plus",
      groups: {
        contacts: "Contacts",
        companies: "Entreprises",
        deals: "Affaires",
        tasks: "Tâches",
        contact_notes: "Notes de contact",
        deal_notes: "Notes d'affaire",
      },
    },
    image_editor: {
      change: "Changer",
      drop_hint:
        "Déposez un fichier à télécharger ou cliquez pour le sélectionner.",
      title: "Télécharger et redimensionner l'image",
      update_image: "Mettre à jour l'image",
    },
    import: {
      action: {
        download_error_report: "Téléchargez le rapport d'erreur",
        import: "Importer",
        import_another: "Importer un autre fichier",
      },
      error: {
        unable: "Impossible d'importer ce fichier.",
      },
      idle: {
        description_1:
          "Vous pouvez importer des ventes, des entreprises, des contacts, des entreprises, des notes et des tâches.",
        description_2:
          "Les données doivent se trouver dans un fichier JSON correspondant à l'exemple suivant :",
        csv: "Vous pouvez aussi importer des contacts, des entreprises ou des affaires depuis un fichier CSV.",
      },
      status: {
        all_success: "Tous les enregistrements ont été importés avec succès.",
        complete: "Importation terminée.",
        failed: "Échoué",
        imported: "Importé",
        in_progress: "Import en cours, veuillez ne pas quitter cette page.",
        some_failed: "Certains enregistrements n'ont pas été importés.",
        table_caption: "Statut d'importation",
      },
      title: "Importer depuis JSON",
    },
    settings: {
      access: {
        active: "Actif",
        admin: "Admin",
        approver: "Approbateur",
        description:
          "Les personnes qui peuvent se connecter à cet espace de travail, et leurs droits.",
        empty: "Aucun membre pour l'instant.",
        errors: {
          config_invalid:
            "Les invitations ne sont pas configurées sur ce serveur. Demandez à un administrateur de vérifier sa configuration.",
          human_required:
            "Seules des personnes peuvent consulter les membres de l'espace de travail.",
          invalid_input: "Saisissez une adresse e-mail valide.",
          invite: "L'invitation a échoué. Réessayez.",
          invite_domain_not_allowed:
            "Seules les adresses example.invalid peuvent être invitées tant que l'envoi des invitations est désactivé.",
          load: "Impossible de charger les membres de l'espace de travail.",
          revoke: "L'accès n'a pas été révoqué. Réessayez.",
        },
        invite: "Inviter",
        invite_success: "%{name} a été invité(e)",
        invite_title: "Inviter un membre",
        invited: "Invité",
        loading: "Chargement des membres de l'espace de travail",
        revoke: "Révoquer",
        revoke_member: "Révoquer %{name}",
        revoke_success: "Accès révoqué pour %{name}",
        revoked: "Révoqué",
      },
      about: "À propos",
      companies: {
        sectors: "Secteurs",
      },
      dark_mode_logo: "Logo du mode sombre",
      deals: {
        categories: "Catégories",
        currency: "Devise",
        pipeline_help:
          "Sélectionnez les étapes d'affaire à considérer comme des affaires dans le pipeline.",
        pipeline_statuses: "Statuts des pipelines",
        stages: "Étapes",
      },
      google: {
        connect: "Connecter",
        connect_account: "Connecter %{account}",
        connect_success: "%{account} est connecté",
        completing: "Finalisation de la connexion Google",
        description:
          "Les comptes Google que cet espace de travail peut lire. L'accès est en lecture seule.",
        disconnect: "Déconnecter",
        disconnect_account: "Déconnecter %{account}",
        disconnect_success: "%{account} est déconnecté",
        disconnect_unconfirmed:
          "%{account} est déconnecté ici, mais Google ne l'a pas confirmé. Retirez aussi l'accès dans le compte Google.",
        empty: "Aucun compte Google n'est désigné pour cet espace de travail.",
        errors: {
          access_denied:
            "L'accès Google n'a pas été accordé. Aucun compte n'a été connecté.",
          account_conflict:
            "Cette identité Google ne correspond pas à celle déjà connectée. Déconnectez d'abord ce compte.",
          account_mismatch:
            "Le consentement provient d'un compte Google différent ou non vérifié. Connectez-vous à Google avec le compte indiqué.",
          account_owned_elsewhere:
            "Une autre personne a connecté ce compte Google. Elle doit d'abord le déconnecter.",
          account_not_designated:
            "Ce compte Google n'est pas désigné pour cet espace de travail.",
          approval_forbidden:
            "Seuls les approbateurs peuvent modifier les connexions Google.",
          capability_missing:
            "Ce compte Google n'a pas autorisé cet accès. Reconnectez-le et autorisez l'accès.",
          complete: "La connexion Google n'a pas abouti. Réessayez.",
          config_invalid:
            "Les connexions Google ne sont pas configurées sur ce serveur. Demandez à un administrateur de vérifier sa configuration.",
          connection_missing: "Ce compte Google n'est pas connecté.",
          consent_expired:
            "Cette demande de consentement a expiré ou a déjà été utilisée. Recommencez.",
          disconnect: "Le compte n'a pas été déconnecté. Réessayez.",
          human_required:
            "Seules des personnes peuvent consulter les connexions Google.",
          load: "Impossible de charger les connexions Google.",
          offline_access_missing:
            "Google n'a pas accordé d'accès durable. Recommencez et autorisez l'accès.",
          provider_error: "Google n'a pas pu traiter la demande. Réessayez.",
          scopes_unexpected:
            "Google n'a pas accordé exactement l'accès en lecture seule demandé. Recommencez.",
          start:
            "La page de consentement Google n'a pas pu être ouverte. Réessayez.",
          state_actor_mismatch:
            "Une autre personne a lancé cette demande de consentement. Lancez la vôtre.",
        },
        loading: "Chargement des connexions Google",
        reconnect: "Reconnecter",
        reconnect_account: "Reconnecter %{account}",
        reconnect_reasons: {
          credential_missing: "L'accès enregistré est introuvable.",
          provider_revoked: "Google a révoqué l'accès.",
          scopes_changed: "L'accès accordé a changé.",
        },
        scopes: {
          calendar: "Agenda en lecture seule",
          gmail: "Gmail en lecture seule",
          other: "Accès non reconnu",
        },
        sources: {
          calendar: "Synchronisation de l'agenda",
          gmail: "Synchronisation de Gmail",
        },
        status: {
          connected: "Connecté",
          disconnected: "Déconnecté",
          not_connected: "Non connecté",
          partly_connected: "Partiellement connecté",
          reconnect_needed: "Reconnexion nécessaire",
        },
        sync: {
          backoff: "Nouvelle tentative à venir",
          idle: "Synchronisé",
          last_synced: "Dernière synchronisation :",
          not_synced: "Pas encore synchronisé",
          reconnect_required: "Arrêtée",
          resync_required: "Synchronisation complète nécessaire",
          running: "Synchronisation en cours",
        },
        sync_errors: {
          access_revoked: "l'accès Google a été révoqué",
          cursor_expired: "la dernière position a expiré",
          disconnected: "le compte a été déconnecté",
          processing_failed: "certains éléments n'ont pas pu être traités",
          provider_unavailable: "Google était indisponible",
          rate_limited: "Google a limité les requêtes",
        },
      },
      light_mode_logo: "Logo du mode clair",
      notes: {
        statuses: "Statuts",
      },
      reset_defaults: "Réinitialiser aux valeurs par défaut",
      save_error: "Échec de l'enregistrement de la configuration",
      saved: "Configuration enregistrée avec succès",
      saving: "Enregistrement...",
      tasks: {
        types: "Types",
      },
      preferences: "Préférences",
      title: "Paramètres",
      app_title: "Titre de l'application",
      sections: {
        access: "Accès",
        branding: "Image de marque",
        google_connections: "Connexions Google",
      },
      validation: {
        duplicate: "%{display_name} en double : %{items}",
        in_use:
          "Impossible de supprimer %{display_name} encore utilisés par des affaires : %{items}",
        validating: "Validation\u2026",
        entities: {
          categories: "catégories",
          stages: "étapes",
        },
      },
    },
    theme: {
      dark: "Sombre",
      label: "Thème",
      light: "Clair",
      system: "Système",
    },
    language: "Langue",
    navigation: {
      label: "Navigation CRM",
    },
    profile: {
      add_secondary_email: "Ajouter un e-mail",
      email_taken: "%{email} est déjà utilisée par un autre utilisateur",
      no_secondary_emails: "Aucun",
      secondary_email_invalid: "%{email} n'est pas une adresse e-mail valide",
      secondary_email_is_primary: "%{email} est déjà votre adresse principale",
      secondary_email_taken:
        "%{email} est déjà utilisée par un autre utilisateur",
      too_many_secondary_emails:
        "Vous ne pouvez pas ajouter plus de 10 adresses e-mail secondaires",
      secondary_emails_help:
        "Autres adresses depuis lesquelles vous envoyez des e-mails. Laissez-en une vide pour la supprimer.",
      inbound: {
        description:
          "Vous pouvez commencer à envoyer des e-mails vers l'adresse de réception de votre serveur, par exemple en l'ajoutant au champ %{field}. aut0 CRM traitera les e-mails et ajoutera des notes aux contacts correspondants.",
        title: "E-mail entrant",
      },
      mcp: {
        title: "Serveur MCP",
        description:
          "Utilisez cette URL pour connecter votre assistant IA aux données de votre CRM via le Model Context Protocol (MCP).",
      },
      password: {
        change: "Changer le mot de passe",
      },
      password_reset_sent:
        "Un e-mail de réinitialisation du mot de passe a été envoyé à votre adresse e-mail",
      record_not_found: "Enregistrement introuvable",
      title: "Profil",
      updated: "Votre profil a été mis à jour",
      update_error: "Une erreur s'est produite. Veuillez réessayer",
    },
    validation: {
      invalid_url: "Doit être une URL valide",
      invalid_linkedin_url: "L'URL doit provenir de linkedin.com",
    },
  },
} satisfies CrmMessages;
