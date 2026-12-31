import { Clock, TrendingUp } from "lucide-react";
import { page, userEvent } from "vitest/browser";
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

  it.each([
    ["a value no option offers", { status: "archived" }, 1],
    ["an owner the options do not list", { sales_id: 7 }, 1],
    [
      "both ends of a date range as one filter",
      { ...SINCE_WEEK_START, ...BEFORE_WEEK_START },
      1,
    ],
    ["two filters", { status: "archived", ...SINCE_WEEK_START }, 2],
  ])("counts and clears %s", async (_, filter, count) => {
    const screen = await renderFilters({ ...PAGE_FILTERS, ...filter });
    const clear = screen.getByRole("button", { name: /^Clear/ });

    await expect.element(clear).toHaveTextContent(`Clear ${count}`);
    await clear.click();

    await expectAddressFilter(screen, PAGE_FILTERS);
  });

  it("does not apply an option whose value is not known yet", async () => {
    const screen = await renderFilters({ status: "hot" });

    await optionOf(screen, "Mine", false).click();

    await expect.element(optionOf(screen, "Mine", false)).toBeVisible();
    await expectAddressFilter(screen, { status: "hot" });
  });

  it("draws rows, groups and the applied row as designed in a 232 px sidebar", async () => {
    const screen = await renderFilters({ status: "hot" });
    const applied = optionOf(screen, "Hot 3", true);
    await expect.element(applied).toBeVisible();

    for (const [name, pressed] of [
      ["This week", false],
      ["Cold", false],
      ["Hot 3", true],
    ] as const) {
      const row = optionOf(screen, name, pressed).element();
      expect(row.getBoundingClientRect().height).toBe(28);
      expect(getComputedStyle(row).fontSize).toBe("14px");
    }
    const [activity, status] = ["Last activity", "Status"].map((name) =>
      screen.getByRole("region", { name }).element().getBoundingClientRect(),
    );
    expect(activity.width).toBe(204);
    expect(status.top - activity.bottom).toBe(11);
    expect(getComputedStyle(applied.element())).toMatchObject({
      backgroundColor: "rgba(142, 180, 245, 0.18)",
      color: "rgb(255, 255, 255)",
      fontWeight: "500",
    });
  });

  it("names each group and option, and reaches Clear and the options with Tab in order", async () => {
    const screen = await renderFilters({ status: "hot" });
    const status = screen.getByRole("region", { name: "Status" });
    await expect
      .element(status.getByRole("button", { name: "Hot 3", pressed: true }))
      .toBeVisible();
    await expect
      .element(status.getByRole("button", { name: "Cold", pressed: false }))
      .toBeVisible();
    await expect
      .element(
        screen
          .getByRole("region", { name: "Last activity" })
          .getByRole("button", { name: "This week", pressed: false }),
      )
      .toBeVisible();

    const region = screen.getByRole("region", { name: "Filter contacts" });
    (region.element() as HTMLElement).focus();
    for (const name of [
      "Clear 1 filter",
      "This week",
      "Before this week",
      "Cold",
      "Hot 3",
      "Mine",
      "Riley Chen",
    ]) {
      await userEvent.tab();
      await expect
        .element(screen.getByRole("button", { name, exact: true }))
        .toHaveFocus();
    }
  });
});
