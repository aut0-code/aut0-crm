import { i18nProvider } from "../i18nProvider";

describe("redesign area messages", () => {
  afterEach(async () => {
    await i18nProvider.changeLocale("en");
  });

  it.each([
    ["crm.today.title", "Today", "Aujourd'hui"],
    ["crm.approvals.title", "Approvals", "Approbations"],
    ["crm.contacts.title", "Contacts", "Contacts"],
    ["crm.companies.title", "Companies", "Entreprises"],
    ["crm.deals.title", "Deals", "Affaires"],
    ["crm.forms.edit_contact", "Edit contact", "Modifier le contact"],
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
