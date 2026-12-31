import { useListContext } from "ra-core";
import { Tag } from "lucide-react";
import { page } from "vitest/browser";
import { i18nProvider } from "@/components/atomic-crm/providers/commons/i18nProvider";
import { SideFilterGroup, SideFilterOption, SideSection } from ".";
import { contactsUrl, renderContactsPage } from "./testSidebar.test.helper";

const ListSummary = () => {
  const { total, filterValues } = useListContext();
  return (
    <p>
      {total} contacts, status {String(filterValues.status)}
    </p>
  );
};

const findRegion = () => document.querySelector('[data-region="side-section"]');

const findSlot = () =>
  document.querySelector('nav[aria-label="Main"]')!
    .nextElementSibling as HTMLElement;

describe("SideSection", () => {
  beforeEach(async () => {
    await page.viewport(1440, 960);
  });

  it("shows the page's section in the slot, with the page's list context", async () => {
    const screen = await renderContactsPage(
      <SideSection title="Filter contacts" label="Contacts tools">
        <ListSummary />
      </SideSection>,
      { url: contactsUrl({ status: "hot" }) },
    );

    const region = screen.getByRole("region", { name: "Contacts tools" });
    await expect
      .element(region.getByRole("heading", { name: "Filter contacts" }))
      .toBeVisible();
    await expect
      .element(region.getByText("2 contacts, status hot"))
      .toBeVisible();
    expect(findSlot().firstElementChild).toBe(region.element());
    expect(getComputedStyle(region.element()).borderTopWidth).toBe("1px");
  });

  it("empties the slot, divider included, when the user leaves the page", async () => {
    const screen = await renderContactsPage(
      <SideSection title="Filter contacts">
        <ListSummary />
      </SideSection>,
    );
    await expect
      .element(screen.getByRole("region", { name: "Filter contacts" }))
      .toBeVisible();

    await screen.getByRole("link", { name: "Companies" }).click();

    await expect
      .element(screen.getByRole("heading", { name: "Another page" }))
      .toBeVisible();
    expect(findRegion()).toBeNull();
    expect(findSlot().childNodes).toHaveLength(0);
    expect(getComputedStyle(findSlot()).borderTopWidth).toBe("0px");
  });

  it("shows no divider while no page fills the slot", async () => {
    const screen = await renderContactsPage(<h1>No section</h1>);
    await expect
      .element(screen.getByRole("heading", { name: "No section" }))
      .toBeVisible();

    expect(findSlot().childNodes).toHaveLength(0);
    expect(getComputedStyle(findSlot()).borderTopWidth).toBe("0px");
  });

  it("renders nothing where the layout has no slot, as on phones", async () => {
    const screen = await renderContactsPage(
      <>
        <h1>Contacts</h1>
        <SideSection title="Filter contacts">
          <ListSummary />
        </SideSection>
      </>,
      { hasSlot: false },
    );

    await expect
      .element(screen.getByRole("heading", { name: "Contacts" }))
      .toBeVisible();
    expect(findRegion()).toBeNull();
    expect(document.body.textContent).not.toContain("Filter contacts");
  });

  it("scrolls to its last control in a short window without moving the links or the person card", async () => {
    await page.viewport(1440, 700);
    const screen = await renderContactsPage(
      <SideSection title="Filter contacts">
        {["Status", "Tags", "Tasks"].map((group) => (
          <SideFilterGroup key={group} icon={Tag} label={group}>
            {[1, 2, 3, 4, 5].map((option) => (
              <SideFilterOption
                key={option}
                label={`${group} ${option}`}
                value={{ [group]: option }}
              />
            ))}
          </SideFilterGroup>
        ))}
      </SideSection>,
    );
    const lastOption = screen.getByRole("button", { name: "Tasks 5" });
    await expect.element(lastOption).toBeInTheDocument();
    const boxOf = (element: Element) => element.getBoundingClientRect();
    const links = screen.getByRole("navigation", { name: "Main" }).element();
    const personCard = screen
      .getByRole("button", { name: "Riley Chen" })
      .element();
    const region = findRegion()!;
    const linksBefore = boxOf(links);
    const personCardBefore = boxOf(personCard);
    expect(boxOf(lastOption.element()).top).toBeGreaterThan(
      boxOf(region).bottom,
    );

    region.scrollTo({ top: region.scrollHeight });

    expect(region.scrollTop).toBeGreaterThan(0);
    expect(boxOf(lastOption.element()).bottom).toBeLessThanOrEqual(
      boxOf(region).bottom,
    );
    expect(boxOf(lastOption.element()).height).toBe(28);
    expect(boxOf(links)).toEqual(linksBefore);
    expect(boxOf(personCard)).toEqual(personCardBefore);
    expect(personCardBefore.bottom).toBe(700 - 14);
    expect(document.documentElement.scrollHeight).toBe(700);
  });
});

describe("side section messages", () => {
  afterEach(async () => {
    await i18nProvider.changeLocale("en");
  });

  it.each([
    ["en", 1, "Clear 1", "Clear 1 filter"],
    ["en", 2, "Clear 2", "Clear 2 filters"],
    ["fr", 1, "Effacer 1", "Effacer 1 filtre"],
    ["fr", 2, "Effacer 2", "Effacer 2 filtres"],
  ])(
    "names the clear button in %s for %i applied",
    async (locale, smart_count, text, name) => {
      await i18nProvider.changeLocale(locale);

      const translate = (key: string) =>
        i18nProvider.translate(key, { smart_count });

      expect(translate("crm.sideSection.clear")).toBe(text);
      expect(translate("crm.sideSection.clear_label")).toBe(name);
    },
  );
});
