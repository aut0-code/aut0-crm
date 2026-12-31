import { HttpError, type DataProvider } from "ra-core";
import { render } from "vitest-browser-react";
import { page, userEvent, type Locator } from "vitest/browser";
import {
  StoryWrapper,
  buildCompany,
  buildDeal,
  createCrmDb,
} from "@/test/StoryWrapper";

import { createDataProvider } from "../providers/fakerest";
import type { Deal } from "../types";

const COMPANY = buildCompany({ name: "Summit Ortho", sector: "Orthopedics" });
const PILOT = buildDeal({
  name: "Summit pilot",
  amount: 90720,
  fee_percent: 15,
  term_months: 12,
  stage: "initial",
});
const OTHER = buildDeal({ id: 2, name: "Other agreement", stage: "won" });

const createProvider = (pilot: Partial<Deal> = {}) =>
  createDataProvider({
    db: createCrmDb({
      companies: [COMPANY],
      deals: [{ ...PILOT, ...pilot }, OTHER],
    }),
    latency: 0,
    silent: true,
  });

const openAt = async (
  path: string,
  dataProvider: Partial<
    ReturnType<typeof createDataProvider>
  > = createProvider(),
) => {
  window.location.hash = path;
  const screen = await render(
    <StoryWrapper dataProvider={dataProvider} routing="hash">
      {null}
    </StoryWrapper>,
  );
  const board = screen.getByRole("region", { name: "Initial" });
  return {
    screen,
    sheet: screen.getByRole("dialog", { name: "Summit pilot" }),
    card: board.getByRole("button", { name: /Summit pilot/ }),
    otherCard: screen.getByRole("button", { name: /Other agreement/ }),
  };
};

const pilotCard = () =>
  document.querySelector('[data-rfd-drag-handle-draggable-id="1"]');

const clickBoard = () =>
  userEvent.click(document.querySelector('[data-slot="sheet-overlay"]')!, {
    position: { x: 20, y: 300 },
  });

const waitForStillSheet = (sheet: Locator) =>
  expect
    .poll(() => sheet.element().getAnimations({ subtree: true }).length)
    .toBe(0);

const FILTERED_BOARD = `/deals?filter=${encodeURIComponent(
  JSON.stringify({ q: "Summit pilot" }),
)}`;

// The toast about the failure can cover the button, so a click may not reach it.
const pressRetry = async (alert: Locator) => {
  const retry = alert.getByRole("button", { name: "Retry" }).element();
  (retry as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
};

describe("deal sheet", () => {
  beforeEach(() => page.viewport(1280, 800));
  afterEach(() => {
    window.location.hash = "";
  });

  it("opens a deal from its direct address over the board", async () => {
    const { sheet } = await openAt("/deals/1/show");

    await expect.element(sheet).toBeVisible();
    await expect.poll(pilotCard).toBeInTheDocument();
  });

  it.each([
    { name: "browser back", leave: async () => window.history.back() },
    {
      name: "Close deal",
      leave: () =>
        userEvent.click(page.getByRole("button", { name: "Close deal" })),
    },
  ])("returns to the filtered board on $name", async ({ leave }) => {
    const { sheet, card, otherCard } = await openAt(FILTERED_BOARD);
    await expect.element(card).toBeVisible();
    await expect.element(otherCard).not.toBeInTheDocument();
    await card.click();
    await expect.element(sheet).toBeVisible();

    await leave();

    await expect.element(sheet).not.toBeInTheDocument();
    await expect.element(card).toBeVisible();
    await expect.element(otherCard).not.toBeInTheDocument();
    await expect
      .poll(() => decodeURIComponent(window.location.hash))
      .toMatch(/^#\/deals\?.*"q":"Summit pilot"/);
  });

  it.each([
    { name: "Escape", close: () => userEvent.keyboard("{Escape}") },
    { name: "a click on the dimmed board", close: clickBoard },
    {
      name: "Close deal",
      close: () =>
        userEvent.click(page.getByRole("button", { name: "Close deal" })),
    },
  ])("closes on $name and focuses the deal's card", async ({ close }) => {
    const { sheet, card } = await openAt("/deals");
    await card.click();
    await expect.element(sheet).toBeVisible();

    await close();

    await expect.element(sheet).not.toBeInTheDocument();
    await expect.poll(() => document.activeElement).toBe(pilotCard());
    expect(window.location.hash).toMatch(/^#\/deals(\?|$)/);
  });

  it("keeps Tab inside the open sheet", async () => {
    const { sheet } = await openAt("/deals/1/show");
    await expect
      .element(sheet.getByRole("link", { name: /Summit Ortho/ }))
      .toBeVisible();
    const tabbableCount = sheet
      .element()
      .querySelectorAll("a, button, input, textarea").length;

    for (let press = 0; press <= tabbableCount + 1; press++) {
      await userEvent.keyboard("{Tab}");
      await expect
        .poll(() => sheet.element().contains(document.activeElement))
        .toBe(true);
    }
  });

  it("leaves the focus to the form when Edit is pressed", async () => {
    const { screen, sheet } = await openAt("/deals/1/show");

    await sheet.getByRole("link", { name: "Edit" }).click();

    await expect
      .element(screen.getByRole("link", { name: "Back to deal" }))
      .toBeVisible();
    await expect.element(sheet).not.toBeInTheDocument();
    await expect
      .poll(() =>
        screen.getByRole("dialog").element().contains(document.activeElement),
      )
      .toBe(true);
  });

  it("shows the company, the name, the fee and the term, but no forecast, in its header", async () => {
    const { sheet } = await openAt("/deals/1/show");
    const header = sheet.getByRole("banner");

    await expect
      .element(header.getByRole("link", { name: "Summit Ortho Orthopedics" }))
      .toHaveAttribute("href", "#/companies/1/show");
    await expect
      .element(header.getByRole("heading", { name: "Summit pilot" }))
      .toBeVisible();
    await expect.element(header.getByText("15% of wins")).toBeVisible();
    await expect.element(header.getByText("1 year contract")).toBeVisible();
    await expect.element(header.getByText(/\$/)).not.toBeInTheDocument();
  });

  it.each([
    { term_months: 24, term: "2 year contract" },
    { term_months: 6, term: "6 month contract" },
  ])("reads a term of $term_months months as $term", async (deal) => {
    const { sheet } = await openAt(
      "/deals/1/show",
      createProvider({ term_months: deal.term_months }),
    );

    await expect.element(sheet.getByText(deal.term)).toBeVisible();
  });

  it("archives the deal from the More deal actions menu", async () => {
    const { screen, sheet, card } = await openAt("/deals/1/show");

    await sheet.getByRole("button", { name: "More deal actions" }).click();
    await screen.getByRole("menuitem", { name: "Archive" }).click();

    await expect.element(screen.getByText("Deal archived")).toBeVisible();
    await expect.element(sheet).not.toBeInTheDocument();
    await expect.element(card).not.toBeInTheDocument();
  });

  it("offers only the way back to the board for an archived deal", async () => {
    const { sheet } = await openAt(
      "/deals/1/show",
      createProvider({ archived_at: "2026-01-01T00:00:00Z" }),
    );

    await expect.element(sheet.getByText("Archived Deal")).toBeVisible();
    await expect
      .element(sheet.getByRole("button", { name: "Send back to the board" }))
      .toBeVisible();
    await expect
      .element(sheet.getByRole("link", { name: "Edit" }))
      .not.toBeInTheDocument();
    await expect
      .element(sheet.getByRole("button", { name: "More deal actions" }))
      .not.toBeInTheDocument();
    await expect
      .element(sheet.getByRole("button", { name: "Close deal" }))
      .toBeVisible();
  });

  const UNLISTED_DEAL = { ...PILOT, id: 3 };
  const failingWith = (error: Error) => {
    const dataProvider = createProvider();
    let isFailing = true;
    const getOne = ((resource, params) => {
      if (resource !== "deals") return dataProvider.getOne(resource, params);
      return isFailing
        ? Promise.reject(error)
        : Promise.resolve({ data: UNLISTED_DEAL });
    }) as DataProvider["getOne"];
    return {
      dataProvider: { ...dataProvider, getOne },
      recover: () => {
        isFailing = false;
      },
    };
  };

  it("offers Retry when the deal does not load", async () => {
    const { dataProvider, recover } = failingWith(new Error("Offline"));
    const { screen, sheet } = await openAt("/deals/3/show", dataProvider);
    const alert = screen
      .getByRole("alert")
      .filter({ hasText: "This deal could not be loaded." });
    await expect.element(alert).toBeVisible();

    recover();
    await pressRetry(alert);

    await expect.element(sheet).toBeVisible();
    await expect.element(alert).not.toBeInTheDocument();
  });

  it("says that a deal no longer exists and still closes", async () => {
    const { dataProvider } = failingWith(new HttpError("No rows", 406));
    const { screen } = await openAt("/deals/3/show", dataProvider);
    const sheet = screen.getByRole("dialog", { name: "Deal" });
    await expect.element(sheet.getByText("Deal not found")).toBeVisible();

    await sheet.getByRole("button", { name: "Close deal" }).click();

    await expect.element(sheet).not.toBeInTheDocument();
  });

  it("says that a deal on the board no longer exists and offers no action on it", async () => {
    const { dataProvider } = failingWith(new HttpError("No rows", 406));
    const { screen, card } = await openAt("/deals", dataProvider);

    await card.click();

    const sheet = screen.getByRole("dialog", { name: "Deal" });
    await expect.element(sheet.getByText("Deal not found")).toBeVisible();
    await expect
      .element(sheet.getByText("Summit pilot"))
      .not.toBeInTheDocument();
    await expect
      .element(sheet.getByRole("link", { name: "Edit" }))
      .not.toBeInTheDocument();
    await expect
      .element(sheet.getByRole("button", { name: "More deal actions" }))
      .not.toBeInTheDocument();
  });

  it.each([
    { name: "browser back", leave: async () => window.history.back() },
    { name: "Escape", leave: () => userEvent.keyboard("{Escape}") },
  ])(
    "takes a deal that no longer exists off the board on $name",
    async ({ leave }) => {
      const { dataProvider } = failingWith(new HttpError("No rows", 406));
      const { screen, card, otherCard } = await openAt("/deals", dataProvider);
      await expect.element(card).toBeVisible();
      await dataProvider.delete("deals", { id: PILOT.id, previousData: PILOT });
      await card.click();
      await expect.element(screen.getByText("Deal not found")).toBeVisible();

      await leave();

      await expect.element(card).not.toBeInTheDocument();
      await expect.element(otherCard).toBeVisible();
    },
  );

  it("keeps showing a deal from the board when only its refresh fails", async () => {
    const { dataProvider } = failingWith(new Error("Offline"));
    const getOne = vi.spyOn(dataProvider, "getOne");
    const { sheet, card } = await openAt("/deals", dataProvider);

    await card.click();

    await expect
      .poll(() => getOne.mock.calls.some(([resource]) => resource === "deals"))
      .toBe(true);
    await waitForStillSheet(sheet);
    await expect
      .element(sheet.getByRole("link", { name: "Edit" }))
      .toBeVisible();
  });

  it("does not carry an unsaved note over to another deal", async () => {
    const { screen, sheet } = await openAt("/deals/1/show");
    await sheet.getByRole("button", { name: "Add note" }).click();
    await sheet.getByRole("textbox").first().fill("Only for Summit");

    window.location.hash = "/deals/2/show";

    const other = screen.getByRole("dialog", { name: "Other agreement" });
    await expect
      .element(other.getByRole("button", { name: "Add note" }))
      .toBeVisible();
    await expect.element(other.getByRole("textbox")).not.toBeInTheDocument();
  });

  it("offers Retry when the notes do not load", async () => {
    const dataProvider = createProvider();
    let isFailing = true;
    const getList = ((resource, params) =>
      resource === "deal_notes" && isFailing
        ? Promise.reject(new Error("Offline"))
        : dataProvider.getList(resource, params)) as DataProvider["getList"];
    const { sheet } = await openAt("/deals/1/show", {
      ...dataProvider,
      getList,
    });
    const alert = sheet
      .getByRole("alert")
      .filter({ hasText: "Error loading notes" });
    await expect.element(alert).toBeVisible();

    isFailing = false;
    await pressRetry(alert);

    await expect.element(sheet.getByText("No notes yet")).toBeVisible();
    await expect.element(alert).not.toBeInTheDocument();
  });

  const LONG_NAME =
    "North Valley Orthopedic Surgery and Sports Medicine Associates – Commercial Insurance Reimbursement Services Agreement Renewal for Greater Metro and Northern Regional Outpatient Clinics";

  it.each([
    { width: 320, height: 568 },
    { width: 568, height: 320 },
  ])(
    "lets the details of a deal with a long name scroll into view at $width by $height",
    async ({ width, height }) => {
      await page.viewport(width, height);
      const { screen } = await openAt(
        "/deals/1/show",
        createProvider({
          name: LONG_NAME,
          fee_percent: 17.25,
          term_months: 18,
        }),
      );
      const sheet = screen.getByRole("dialog", { name: LONG_NAME });
      const participants = sheet.getByRole("heading", {
        name: /^Participants/,
      });
      await expect.element(participants).toBeInTheDocument();
      await waitForStillSheet(sheet);

      participants.element().scrollIntoView({ block: "center" });

      const { top, bottom } = participants.element().getBoundingClientRect();
      expect(top).toBeGreaterThanOrEqual(0);
      expect(bottom).toBeLessThanOrEqual(height);
    },
  );

  it("keeps the header in place while the details scroll on a small screen", async () => {
    await page.viewport(320, 568);
    const { sheet } = await openAt(
      "/deals/1/show",
      createProvider({ description: "Line\n".repeat(60) }),
    );
    await expect.element(sheet.getByText("15% of wins")).toBeVisible();
    await waitForStillSheet(sheet);

    sheet
      .getByRole("button", { name: "Add note" })
      .element()
      .scrollIntoView({ block: "end" });

    expect(
      sheet.getByRole("banner").element().getBoundingClientRect().top,
    ).toBe(0);
  });

  it.each([320, 390, 768, 1024, 1440, 1920])(
    "scrolls nothing sideways at %i px",
    async (width) => {
      await page.viewport(width, 844);
      const { sheet } = await openAt(
        "/deals/1/show",
        createProvider({
          name: "Summit pilot",
          description: "a".repeat(200),
        }),
      );
      await expect.element(sheet.getByText("15% of wins")).toBeVisible();
      await waitForStillSheet(sheet);

      const box = sheet.element().getBoundingClientRect();
      const isPhone = width < 768;

      expect(box.width).toBe(isPhone ? width : 600);
      expect(box.right).toBe(width);
      expect(box.height).toBe(844);
      const tooWide = [
        sheet.element(),
        ...sheet.element().querySelectorAll("header, header ~ div"),
      ].filter(({ scrollWidth, clientWidth }) => scrollWidth > clientWidth);
      expect(tooWide).toEqual([]);
    },
  );
});
