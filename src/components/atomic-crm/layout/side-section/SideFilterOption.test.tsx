import { Clock, TrendingUp } from "lucide-react";
import { page } from "vitest/browser";
import { SideFilterGroup, SideFilterOption, SideSection } from ".";
import { contactsUrl, renderContactsPage } from "./testSidebar.test.helper";

const PAGE_FILTERS = { q: "lena", prospect_cohort: true };
const WEEK_START = "2025-01-06T00:00:00.000Z";
const SINCE_WEEK_START = { "last_seen@gte": WEEK_START };
const BEFORE_WEEK_START = { "last_seen@lte": WEEK_START };

const renderFilters = (filter: Record<string, unknown> = {}) =>
  renderContactsPage(
    <SideSection title="Filter contacts">
      <SideFilterGroup icon={Clock} label="Last activity">
        <SideFilterOption
          label="This week"
          value={{ ...SINCE_WEEK_START, "last_seen@lte": undefined }}
        />
        <SideFilterOption
          label="Before this week"
          value={{ ...BEFORE_WEEK_START, "last_seen@gte": undefined }}
        />
      </SideFilterGroup>
      <SideFilterGroup icon={TrendingUp} label="Status" layout="grid">
        <SideFilterOption
          label="Cold"
          value={{ status: "cold" }}
          dot="rgb(159, 177, 199)"
        />
        <SideFilterOption label="Hot" value={{ status: "hot" }} count={3} />
      </SideFilterGroup>
      <SideFilterOption label="Mine" value={{ sales_id: undefined }} />
    </SideSection>,
    { url: contactsUrl(filter) },
  );

type Screen = Awaited<ReturnType<typeof renderFilters>>;

const optionOf = (screen: Screen, name: string, pressed: boolean) =>
  screen.getByRole("button", { name, pressed, exact: true });

const expectAddressFilter = (screen: Screen, filter: Record<string, unknown>) =>
  expect
    .poll(() =>
      JSON.parse(
        screen.getByLabelText("Address filter").element().textContent!,
      ),
    )
    .toEqual(filter);

describe("SideFilterOption", () => {
  beforeEach(async () => {
    await page.viewport(1440, 960);
  });

  it("applies, replaces and removes options in the address, and clears only those", async () => {
    const screen = await renderFilters(PAGE_FILTERS);
    const clear = screen.getByRole("button", { name: /^Clear/ });
    await expect.element(optionOf(screen, "Cold", false)).toBeVisible();
    await expect.element(clear).not.toBeInTheDocument();

    await optionOf(screen, "Cold", false).click();
    await expectAddressFilter(screen, { ...PAGE_FILTERS, status: "cold" });
    await expect.element(optionOf(screen, "Cold", true)).toBeVisible();
    await expect.element(clear).toHaveTextContent("Clear 1");

    await optionOf(screen, "Hot 3", false).click();
    await expectAddressFilter(screen, { ...PAGE_FILTERS, status: "hot" });
    await expect.element(optionOf(screen, "Cold", false)).toBeVisible();

    await optionOf(screen, "This week", false).click();
    await expectAddressFilter(screen, {
      ...PAGE_FILTERS,
      ...SINCE_WEEK_START,
      status: "hot",
    });
    await expect.element(clear).toHaveTextContent("Clear 2");
    await expect.element(clear).toHaveAccessibleName("Clear 2 filters");

    await optionOf(screen, "Before this week", false).click();
    await expectAddressFilter(screen, {
      ...PAGE_FILTERS,
      ...BEFORE_WEEK_START,
      status: "hot",
    });
    await expect.element(optionOf(screen, "This week", false)).toBeVisible();
    await expect.element(clear).toHaveTextContent("Clear 2");

    await optionOf(screen, "Hot 3", true).click();
    await expectAddressFilter(screen, {
      ...PAGE_FILTERS,
      ...BEFORE_WEEK_START,
    });
    await expect.element(clear).toHaveTextContent("Clear 1");

    await optionOf(screen, "Cold", false).click();
    await expect.element(clear).toHaveTextContent("Clear 2");
    await clear.click();
    await expectAddressFilter(screen, PAGE_FILTERS);
    await expect.element(clear).not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("region", { name: "Filter contacts" }))
      .toHaveFocus();
  });

  it("does not apply an option whose value is not known yet", async () => {
    const screen = await renderFilters({ status: "hot" });

    await optionOf(screen, "Mine", false).click();

    await expect.element(optionOf(screen, "Mine", false)).toBeVisible();
    await expectAddressFilter(screen, { status: "hot" });
  });
});
