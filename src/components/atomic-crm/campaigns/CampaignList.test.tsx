import type { ReactNode } from "react";
import { render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";

import { useIsMobile } from "@/hooks/use-mobile";
import { StoryWrapper } from "@/test/StoryWrapper";
import { setDarkTheme } from "@/test/themeColors";
import { Layout } from "../layout/Layout";
import type { CampaignSummary } from "../providers/supabase/campaigns";

const server = vi.hoisted(() => {
  window._atomicCrmConfig = {
    supabaseUrl: "http://crm.invalid",
    supabasePublishableKey: "test-key",
  };
  return {
    campaigns: [] as CampaignSummary[],
    isDown: false,
    wait: undefined as Promise<void> | undefined,
  };
});
vi.mock("../providers/supabase/campaigns", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchCampaignSummaries: async ({ statuses }: { statuses?: string[] }) => {
    await server.wait;
    if (server.isDown) throw new Error("Failed to fetch");
    return server.campaigns.filter(
      ({ status }) => !statuses || statuses.includes(status),
    );
  },
}));

const buildCampaign = (
  overrides: Partial<CampaignSummary>,
): CampaignSummary => ({
  id: 1,
  name: "RCM companies, automation offer",
  goal: "Companies that sell billing services",
  status: "draft",
  ownerSalesId: 1,
  preparedBy: "Sam Patel",
  updatedAt: "2027-01-02T10:00:00Z",
  peopleCount: 0,
  messageCount: 0,
  sentCount: null,
  repliesCount: null,
  meetingsCount: null,
  ...overrides,
});
const DRAFT = buildCampaign({});
const SUBMITTED = buildCampaign({
  id: 2,
  name: "Anesthesia groups, January",
  goal: "Anesthesiology, 10 or more people",
  status: "needs_approval",
  preparedBy: "Grok Bot",
  peopleCount: 48,
  messageCount: 125,
});
const RUNNING = buildCampaign({
  id: 3,
  name: "Meridian customers, December",
  goal: null,
  status: "running",
  preparedBy: "Riley Chen",
  peopleCount: 48,
  messageCount: 125,
  sentCount: 111,
  repliesCount: 12,
  meetingsCount: 3,
});

const DesktopShell = ({ children }: { children: ReactNode }) =>
  useIsMobile() ? children : <Layout>{children}</Layout>;

const openCampaigns = () =>
  render(
    <StoryWrapper initialEntries={["/campaigns"]} layout={DesktopShell}>
      <div />
    </StoryWrapper>,
  );

const table = page.getByRole("table", { name: "Campaigns" });
const row = ({ name }: CampaignSummary) =>
  table.getByRole("row", { name: new RegExp(name) });
const tab = (name: string) =>
  page
    .getByRole("group", { name: "Show campaigns" })
    .getByRole("button", { name, exact: true });
const newCampaignLink = page.getByRole("link", { name: "New campaign" });

const readCells = (campaign: CampaignSummary) =>
  [...row(campaign).element().children].map((cell) => cell.textContent);

const expectNoSidewaysScroll = () =>
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(
    window.innerWidth,
  );

beforeEach(async () => {
  server.campaigns = [RUNNING, SUBMITTED, DRAFT];
  server.isDown = false;
  server.wait = undefined;
  await page.viewport(1280, 800);
});

afterEach(() => {
  setDarkTheme(false);
});

describe("CampaignList", () => {
  it("shows the server's totals of a started campaign, and Not started for the others", async () => {
    await openCampaigns();

    await expect.element(row(DRAFT)).toBeVisible();
    expect(
      table
        .getByRole("columnheader")
        .elements()
        .map(({ textContent }) => textContent),
    ).toEqual([
      "Campaign",
      "Status",
      "Sent",
      "Replies",
      "Meetings",
      "Prepared by",
    ]);
    expect(readCells(RUNNING)).toEqual([
      "Meridian customers, December",
      "Running",
      "111 of 125 messages",
      "12 of 48",
      "3",
      "Riley Chen",
    ]);
    expect(readCells(SUBMITTED)).toEqual([
      "Anesthesia groups, JanuaryAnesthesiology, 10 or more people",
      "Needs approval",
      "Not started",
      "",
      "",
      "Grok Bot",
    ]);
    expect(readCells(DRAFT).slice(1)).toEqual([
      "Draft",
      "Not started",
      "",
      "",
      "Sam Patel",
    ]);
    await expect
      .element(newCampaignLink)
      .toHaveAttribute("href", "/campaigns/create");
    await expect
      .element(page.getByText(/What is working|Sending health|\bAI\b/))
      .not.toBeInTheDocument();
    expectNoSidewaysScroll();
  });

  it("narrows the list with the keyboard, and returns to All from a tab without campaigns", async () => {
    await openCampaigns();
    await expect.element(row(RUNNING)).toBeVisible();

    (tab("Drafts").element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(row(SUBMITTED)).not.toBeInTheDocument();
    await expect.element(row(DRAFT)).toBeVisible();
    await expect.element(row(RUNNING)).not.toBeInTheDocument();

    await tab("Needs approval").click();
    await expect.element(row(SUBMITTED)).toBeVisible();
    await expect.element(row(DRAFT)).not.toBeInTheDocument();

    await tab("Finished").click();
    await expect.element(page.getByText("No campaigns here")).toBeVisible();
    await page.getByRole("button", { name: "Show all campaigns" }).click();

    await expect.element(row(RUNNING)).toBeVisible();
    await expect
      .element(page.getByRole("heading", { name: "Campaigns" }))
      .toHaveFocus();
  });

  it("offers Retry when the list cannot be loaded, and brings the rows back", async () => {
    server.isDown = true;
    await openCampaigns();
    await expect
      .element(page.getByRole("alert"))
      .toMatchTextContent("Campaigns could not be loaded.");
    await expect.element(table).not.toBeInTheDocument();
    server.isDown = false;

    await page.getByRole("button", { name: "Retry" }).click();

    await expect.element(row(DRAFT)).toBeVisible();
    await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
    await expect
      .element(page.getByRole("heading", { name: "Campaigns" }))
      .toHaveFocus();
  });

  it("shows that it is loading, then offers New campaign to a workspace without campaigns", async () => {
    server.campaigns = [];
    let finishLoading = () => {};
    server.wait = new Promise((resolve) => {
      finishLoading = resolve;
    });
    await openCampaigns();
    await expect
      .element(page.getByRole("status", { name: "Loading campaigns" }))
      .toBeVisible();

    finishLoading();

    await expect.element(page.getByText("No campaigns yet")).toBeVisible();
    await expect.element(newCampaignLink.last()).toBeVisible();
    expect(newCampaignLink.elements()).toHaveLength(2);
  });

  it.each(["light", "dark"])(
    "fits a phone in the %s theme, and asks for a wider screen to build a campaign",
    async (theme) => {
      await page.viewport(390, 844);
      setDarkTheme(theme === "dark");
      await openCampaigns();

      const cards = page.getByRole("list", { name: "Campaigns" });
      await expect
        .element(cards.getByRole("link", { name: new RegExp(RUNNING.name) }))
        .toMatchTextContent(
          "Running111 of 125 messagesReplies12 of 48Meetings3Prepared byRiley Chen",
        );
      await expect
        .element(cards.getByRole("link", { name: new RegExp(SUBMITTED.name) }))
        .toMatchTextContent("Needs approvalNot startedPrepared byGrok Bot");
      await expect.element(table).not.toBeInTheDocument();
      await page.getByRole("button", { name: "New campaign" }).click();

      await expect
        .element(page.getByText("Use a wider screen to build a campaign."))
        .toBeVisible();
      expectNoSidewaysScroll();
    },
  );
});
