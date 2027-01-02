import { i18nProvider } from "../i18nProvider";

describe("redesign area messages", () => {
  afterEach(async () => {
    await i18nProvider.changeLocale("en");
  });

  it.each([
    ["crm.today.title", "Today", "Aujourd'hui"],
    ["crm.today.tools_label", "Today tools", "Outils d'Aujourd'hui"],
    ["crm.today.recently_opened", "Recently opened", "Ouverts récemment"],
    [
      "crm.today.recently_opened_loading",
      "Loading recently opened contacts",
      "Chargement des contacts ouverts récemment",
    ],
    [
      "crm.today.band.note",
      "Nothing is sent until an approver decides. Any change to a draft asks again.",
      "Rien n'est envoyé avant la décision d'un approbateur. Toute modification d'un brouillon demande une nouvelle décision.",
    ],
    [
      "crm.today.band.empty",
      "No drafts are waiting for approval.",
      "Aucun brouillon n'attend d'approbation.",
    ],
    [
      "crm.today.interested_replies.title",
      "Interested replies",
      "Réponses intéressées",
    ],
    ["crm.today.interested_replies.interested", "Interested", "Intéressé"],
    [
      "crm.today.interested_replies.meeting_accepted",
      "Meeting accepted",
      "Rendez-vous accepté",
    ],
    [
      "crm.today.interested_replies.loading",
      "Loading interested replies",
      "Chargement des réponses intéressées",
    ],
    [
      "crm.today.interested_replies.load_error",
      "Interested replies could not be loaded.",
      "Les réponses intéressées n'ont pas pu être chargées.",
    ],
    ["crm.today.pipeline.title", "Pipeline", "Pipeline"],
    ["crm.today.pipeline.open_deals", "Open deals", "Ouvrir les affaires"],
    [
      "crm.today.pipeline.empty",
      "No deals yet.",
      "Aucune affaire pour le moment.",
    ],
    ["crm.today.pipeline.add_deal", "Add a deal", "Ajouter une affaire"],
    [
      "crm.today.pipeline.load_error",
      "The pipeline could not be loaded.",
      "Le pipeline n'a pas pu être chargé.",
    ],
    ["crm.approvals.title", "Approvals", "Approbations"],
    ["crm.campaigns.title", "Campaigns", "Campagnes"],
    ["crm.activity.outcomes.spoke", "Spoke with them", "Personne jointe"],
    ["crm.activity.composer.tabs.text", "Log a text", "Consigner un SMS"],
    ["crm.activity.composer.save.text", "Save text", "Enregistrer le SMS"],
    [
      "crm.activity.composer.directions.text.inbound",
      "They texted",
      "SMS reçu",
    ],
    [
      "crm.activity.composer.follow_up.add",
      "Add a follow-up",
      "Ajouter un suivi",
    ],
    ["crm.contacts.timeline.actions.texted", "texted", "a envoyé un SMS"],
    ["crm.activity.sheet.title", "Log activity", "Consigner une activité"],
    ["crm.activity.sheet.next_steps.in_3_days", "In 3 days", "Dans 3 jours"],
    ["crm.activity.load_more", "Load more activity", "Charger plus d'activité"],
    ["crm.contacts.title", "Contacts", "Contacts"],
    ["crm.contacts.timeline.title", "Timeline", "Chronologie"],
    ["crm.contacts.timeline.filters.all", "All", "Tout"],
    ["crm.contacts.timeline.filters.note", "Notes", "Notes"],
    ["crm.contacts.timeline.filters.outreach", "Outreach", "Prospection"],
    ["crm.contacts.timeline.show_more", "Show more", "Afficher plus"],
    ["crm.contacts.timeline.someone", "Someone", "Quelqu'un"],
    ["crm.companies.title", "Companies", "Entreprises"],
    [
      "crm.companies.recent_activity.title",
      "Recent activity",
      "Activité récente",
    ],
    ["crm.deals.title", "Deals", "Affaires"],
    ["crm.deals.form.new_title", "New deal", "Nouvelle affaire"],
    ["crm.deals.form.edit_title", "Edit deal", "Modifier l'affaire"],
    ["crm.deals.side.title", "Filter deals", "Filtrer les affaires"],
    ["crm.deals.side.label", "Deals tools", "Outils des affaires"],
    ["crm.deals.side.expected_close_options.past-due", "Past due", "En retard"],
    [
      "crm.deals.side.after_signing_options.waiting-first-use",
      "Waiting for first use",
      "En attente d'utilisation",
    ],
    ["crm.forms.edit_contact", "Edit contact", "Modifier le contact"],
    ["crm.forms.new_contact", "New contact", "Nouveau contact"],
    [
      "crm.forms.contact.first_name",
      "First name (required)",
      "Prénom (obligatoire)",
    ],
    ["crm.access.sign_in_title", "Welcome back", "Bon retour parmi nous"],
    ["crm.layout.more", "More", "Plus"],
    ["crm.layout.date.yesterday", "Yesterday", "Hier"],
    ["crm.layout.date.yesterday_inline", "yesterday", "hier"],
    ["crm.contacts.table.next_step", "Next step", "Prochaine étape"],
    [
      "crm.contacts.table.channel_status.blocked",
      "Do not contact",
      "Ne pas contacter",
    ],
    ["crm.contacts.table.no_next_step", "Unavailable", "Indisponible"],
    ["crm.contacts.search", "Search contacts", "Rechercher des contacts"],
    ["crm.contacts.pager.previous", "Previous", "Précédent"],
    [
      "crm.contacts.sort.fields.last_seen",
      "Last activity",
      "Dernière activité",
    ],
    ["crm.contacts.unnamed", "Contact #7", "Contact n° 7"],
  ])("translates %s in both catalogs", async (key, english, french) => {
    await i18nProvider.changeLocale("en");
    expect(i18nProvider.translate(key, { id: 7 })).toBe(english);

    await i18nProvider.changeLocale("fr");
    expect(i18nProvider.translate(key, { id: 7 })).toBe(french);
  });

  it("words the contact counts in both catalogs, for one and for many", async () => {
    const readCounts = () => [
      i18nProvider.translate("crm.contacts.totals.people", { smart_count: 1 }),
      i18nProvider.translate("crm.contacts.totals.companies", {
        smart_count: 61,
      }),
      i18nProvider.translate("crm.contacts.totals.filtered", {
        count: 3,
        smart_count: 214,
      }),
      i18nProvider.translate("crm.contacts.pager.range", {
        from: 1,
        to: 9,
        smart_count: 214,
      }),
    ];

    await i18nProvider.changeLocale("en");
    expect(readCounts()).toEqual([
      "1 person",
      "61 companies",
      "3 of 214 people",
      "1 to 9 of 214 contacts",
    ]);

    await i18nProvider.changeLocale("fr");
    expect(readCounts()).toEqual([
      "1 personne",
      "61 entreprises",
      "3 sur 214 personnes",
      "1 à 9 sur 214 contacts",
    ]);
  });
});
