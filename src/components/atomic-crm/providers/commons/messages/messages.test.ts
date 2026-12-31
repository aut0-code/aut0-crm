import { i18nProvider } from "../i18nProvider";

describe("redesign area messages", () => {
  afterEach(async () => {
    await i18nProvider.changeLocale("en");
  });

  it.each([
    ["crm.today.title", "Today", "Aujourd'hui"],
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
    ["crm.approvals.title", "Approvals", "Approbations"],
    ["crm.contacts.title", "Contacts", "Contacts"],
    ["crm.companies.title", "Companies", "Entreprises"],
    ["crm.deals.title", "Deals", "Affaires"],
    ["crm.forms.edit_contact", "Edit contact", "Modifier le contact"],
    ["crm.forms.new_contact", "New contact", "Nouveau contact"],
    ["crm.access.sign_in_title", "Welcome back", "Bon retour parmi nous"],
    ["crm.layout.more", "More", "Plus"],
    ["crm.layout.date.yesterday", "Yesterday", "Hier"],
    ["crm.layout.date.yesterday_inline", "yesterday", "hier"],
  ])("translates %s in both catalogs", async (key, english, french) => {
    await i18nProvider.changeLocale("en");
    expect(i18nProvider.translate(key)).toBe(english);

    await i18nProvider.changeLocale("fr");
    expect(i18nProvider.translate(key)).toBe(french);
  });
});
