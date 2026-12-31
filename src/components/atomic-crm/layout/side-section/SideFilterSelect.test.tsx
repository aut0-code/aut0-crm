import { Building2, Tag as TagIcon, TrendingUp } from "lucide-react";
import type { DataProvider } from "ra-core";
import { page, userEvent } from "vitest/browser";
import { i18nProvider } from "@/components/atomic-crm/providers/commons/i18nProvider";
import type { Tag } from "@/components/atomic-crm/types";
import {
  SideFilterGroup,
  SideFilterOption,
  SideFilterSelect,
  SideFilterTags,
  SideSection,
  type SideFilterChoice,
} from ".";
import { contactsUrl, renderContactsPage } from "./testSidebar.test.helper";

const PAGE_FILTERS = { q: "lena", prospect_cohort: true };
const LONG_NAME = "Front Range Orthopedics and Sports Medicine of Colorado";
const PRACTICES: SideFilterChoice[] = [
  { id: 11, label: "Aspen Dental" },
  { id: 12, label: "Boulder Family Care" },
  { id: 13, label: "Boulder Spine" },
  { id: 14, label: LONG_NAME },
];
const TAGS: Tag[] = [
  { id: 2, name: "Owner operator", color: "" },
  { id: 1, name: "Colorado", color: "" },
];

const renderFilters = ({
  filter = {},
  choices = PRACTICES,
  isLoading = false,
  getList,
}: {
  filter?: Record<string, unknown>;
  choices?: SideFilterChoice[];
  isLoading?: boolean;
  getList?: DataProvider["getList"];
} = {}) =>
  renderContactsPage(
    <SideSection title="Filter contacts">
      <SideFilterGroup icon={Building2} label="Practice">
        <SideFilterSelect
          source="company_id"
          placeholder="Any practice"
          choices={isLoading ? undefined : choices}
        />
      </SideFilterGroup>
      <SideFilterGroup icon={TrendingUp} label="Status">
        <SideFilterOption label="Hot" value={{ status: "hot" }} />
      </SideFilterGroup>
      <SideFilterGroup icon={TagIcon} label="Tags">
        <SideFilterTags />
      </SideFilterGroup>
    </SideSection>,
    { url: contactsUrl(filter), tags: TAGS, getList },
  );

type Screen = Awaited<ReturnType<typeof renderFilters>>;

const buttonOf = (screen: Screen, name: string) =>
  screen.getByRole("button", { name, exact: true });

const chipOf = (screen: Screen, name: string, pressed: boolean) =>
  screen.getByRole("button", { name, pressed, exact: true });

const optionOf = (screen: Screen, name: string) =>
  screen.getByRole("option", { name, exact: true });

const expectAddressFilter = (screen: Screen, filter: Record<string, unknown>) =>
  expect
    .poll(() =>
      JSON.parse(
        screen.getByLabelText("Address filter").element().textContent!,
      ),
    )
    .toEqual(filter);

const boxOf = (element: Element) => element.getBoundingClientRect();

describe("SideFilterSelect and SideFilterTags", () => {
  beforeEach(async () => {
    await page.viewport(1440, 960);
  });

  it("applies, replaces and removes a value in the address", async () => {
    const screen = await renderFilters({ filter: PAGE_FILTERS });
    const clear = screen.getByRole("button", { name: /^Clear/ });
    await expect
      .element(buttonOf(screen, "Practice"))
      .toHaveTextContent("Any practice");
    await expect.element(clear).not.toBeInTheDocument();

    await buttonOf(screen, "Practice").click();
    await optionOf(screen, "Aspen Dental").click();
    await expectAddressFilter(screen, { ...PAGE_FILTERS, company_id: 11 });
    await expect.element(clear).toHaveTextContent("Clear 1");

    await buttonOf(screen, "Practice: Aspen Dental").click();
    await optionOf(screen, "Boulder Spine").click();
    await expectAddressFilter(screen, { ...PAGE_FILTERS, company_id: 13 });
    await expect.element(clear).toHaveTextContent("Clear 1");

    await buttonOf(screen, "Remove filter Boulder Spine").click();
    await expectAddressFilter(screen, PAGE_FILTERS);
    await expect.element(clear).not.toBeInTheDocument();
    await expect.element(buttonOf(screen, "Practice")).toHaveFocus();
  });

  it("applies, replaces and removes a tag in the address", async () => {
    const screen = await renderFilters({ filter: PAGE_FILTERS });

    await chipOf(screen, "Colorado", false).click();
    await expectAddressFilter(screen, { ...PAGE_FILTERS, "tags@cs": "{1}" });
    await expect.element(chipOf(screen, "Colorado", true)).toBeVisible();

    await chipOf(screen, "Owner operator", false).click();
    await expectAddressFilter(screen, { ...PAGE_FILTERS, "tags@cs": "{2}" });
    await expect.element(chipOf(screen, "Colorado", false)).toBeVisible();

    await chipOf(screen, "Owner operator", true).click();
    await expectAddressFilter(screen, PAGE_FILTERS);
  });

  it("counts and clears the select, option and tag, but not search or the page's switch", async () => {
    const screen = await renderFilters({
      filter: {
        ...PAGE_FILTERS,
        company_id: 12,
        status: "hot",
        "tags@cs": "{1}",
      },
    });
    const clear = screen.getByRole("button", { name: /^Clear/ });
    await expect.element(clear).toHaveTextContent("Clear 3");

    await clear.click();

    await expectAddressFilter(screen, PAGE_FILTERS);
    await expect.element(clear).not.toBeInTheDocument();
    await expect
      .element(buttonOf(screen, "Practice"))
      .toHaveTextContent("Any practice");
  });

  it("opens with Enter, filters by typing, picks with the arrow keys and returns focus on Escape", async () => {
    const screen = await renderFilters();
    await expect.element(buttonOf(screen, "Practice")).toBeVisible();
    (buttonOf(screen, "Practice").element() as HTMLElement).focus();

    await userEvent.keyboard("{Enter}");
    await expect.element(screen.getByRole("combobox")).toHaveFocus();
    await userEvent.keyboard("boulder");
    await expect
      .element(optionOf(screen, "Aspen Dental"))
      .not.toBeInTheDocument();
    await userEvent.keyboard("{ArrowDown}{Enter}");
    await expectAddressFilter(screen, { company_id: 13 });
    const trigger = buttonOf(screen, "Practice: Boulder Spine");
    await expect.element(trigger).toHaveFocus();

    await userEvent.keyboard("{Enter}");
    await expect.element(screen.getByRole("combobox")).toHaveFocus();
    await expect.element(screen.getByRole("combobox")).toHaveValue("");
    await userEvent.keyboard("{Escape}");
    await expect.element(screen.getByRole("combobox")).not.toBeInTheDocument();
    await expect.element(trigger).toHaveFocus();
    await expectAddressFilter(screen, { company_id: 13 });

    await userEvent.tab();
    await expect
      .element(buttonOf(screen, "Remove filter Boulder Spine"))
      .toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expectAddressFilter(screen, {});
  });

  it("searches names, not ids, and says when nothing matches", async () => {
    const screen = await renderFilters();

    await buttonOf(screen, "Practice").click();
    await screen.getByRole("combobox").fill("12");

    await expect.element(screen.getByText("No results")).toBeVisible();
    await expect.element(screen.getByRole("option")).not.toBeInTheDocument();
  });

  it("draws the select and the tag chips as designed in a 232 px sidebar", async () => {
    const screen = await renderFilters();
    const chip = chipOf(screen, "Colorado", false);
    await expect.element(chip).toBeVisible();
    const select = buttonOf(screen, "Practice").element();

    expect(boxOf(select).width).toBe(180);
    expect(boxOf(select).height).toBe(32);
    expect(getComputedStyle(select)).toMatchObject({
      borderRadius: "7px",
      padding: "0px 9px 0px 11px",
      fontSize: "14px",
      color: "rgb(201, 212, 226)",
      backgroundColor: "rgba(255, 255, 255, 0.05)",
    });
    expect(boxOf(chip.element()).height).toBe(26);
    expect(getComputedStyle(chip.element())).toMatchObject({
      borderRadius: "999px",
      padding: "0px 10px",
      fontSize: "13px",
      color: "rgb(201, 212, 226)",
      backgroundColor: "rgba(255, 255, 255, 0.05)",
    });
  });

  it("highlights an applied select at the same size and truncates a long value", async () => {
    const screen = await renderFilters({ filter: { company_id: 14 } });
    const trigger = buttonOf(screen, `Practice: ${LONG_NAME}`);
    await expect.element(trigger).toBeVisible();

    const value = trigger.getByText(LONG_NAME).element();
    expect(value.scrollWidth).toBeGreaterThan(value.clientWidth);
    expect(getComputedStyle(value).textOverflow).toBe("ellipsis");
    expect(getComputedStyle(trigger.element())).toMatchObject({
      backgroundColor: "rgba(142, 180, 245, 0.18)",
      color: "rgb(255, 255, 255)",
      fontWeight: "500",
    });
    const triggerBox = boxOf(trigger.element());
    const removeBox = boxOf(
      buttonOf(screen, `Remove filter ${LONG_NAME}`).element(),
    );
    expect([triggerBox.height, removeBox.height]).toEqual([32, 32]);
    expect(removeBox.left).toBe(triggerBox.right);
    expect(removeBox.right - triggerBox.left).toBe(180);
  });

  it("keeps an applied filter removable while its choices load, without blocking other groups", async () => {
    const screen = await renderFilters({
      filter: { company_id: 12 },
      isLoading: true,
    });

    await buttonOf(screen, "Practice").click();
    await expect.element(screen.getByRole("combobox")).toBeVisible();
    await expect.element(screen.getByRole("option")).not.toBeInTheDocument();
    await expect
      .element(screen.getByText("No results"))
      .not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");

    await chipOf(screen, "Hot", false).click();
    await expectAddressFilter(screen, { company_id: 12, status: "hot" });
    await buttonOf(screen, "Remove filter Practice").click();
    await expectAddressFilter(screen, { status: "hot" });
  });

  it.each([
    ["loading", () => new Promise<never>(() => {})],
    ["failed", () => Promise.reject(new Error("Tags are unavailable"))],
  ])(
    "keeps the Tags label and shows no chips while the list is %s",
    async (_, getTags) => {
      const getList = vi.fn((resource: string) =>
        resource === "tags"
          ? getTags()
          : Promise.resolve({ data: [], total: 0 }),
      );
      const screen = await renderFilters({
        filter: { "tags@cs": "{1}" },
        getList: getList as DataProvider["getList"],
      });
      const tags = screen.getByRole("region", { name: "Tags" });

      await expect.element(tags.getByText("Tags")).toBeVisible();
      await expect
        .poll(() => getList)
        .toHaveBeenCalledWith("tags", expect.anything());
      await expect.element(tags.getByRole("button")).not.toBeInTheDocument();
      await chipOf(screen, "Hot", false).click();
      await expect
        .element(screen.getByRole("button", { name: /^Clear/ }))
        .toHaveTextContent("Clear 2");
    },
  );
});

describe("side filter messages", () => {
  afterEach(async () => {
    await i18nProvider.changeLocale("en");
  });

  it.each([
    ["en", "Remove filter Hot", "Search", "No results"],
    ["fr", "Retirer le filtre Hot", "Rechercher", "Aucun résultat"],
  ])("translates the select in %s", async (locale, remove, search, empty) => {
    await i18nProvider.changeLocale(locale);

    const translate = (key: string) =>
      i18nProvider.translate(`crm.sideSection.${key}`, { name: "Hot" });

    expect(translate("remove_filter")).toBe(remove);
    expect(translate("search")).toBe(search);
    expect(translate("no_results")).toBe(empty);
  });
});
