import { subDays } from "date-fns";
import { CoreAdminContext } from "ra-core";
import { MemoryRouter } from "react-router";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import {
  buildContact,
  createTestAuthProvider,
  StoryWrapper,
} from "@/test/StoryWrapper";
import { i18nProvider } from "../providers/commons/i18nProvider";
import type {
  ApprovalQueueData,
  ApprovalQueueItem,
} from "../providers/supabase/approval-queue";
import type { ContactNote } from "../types";
import { Dashboard } from "./Dashboard";
import { DecisionBand } from "./DecisionBand";
import { MobileDashboard } from "./MobileDashboard";

const server = vi.hoisted(() => {
  window._atomicCrmConfig = {
    supabaseUrl: "http://crm.invalid",
    supabasePublishableKey: "test-key",
  };
  return {
    readQueue: vi.fn<() => Promise<unknown>>(),
    readCount: vi.fn<() => Promise<number>>(),
  };
});
vi.mock("../providers/supabase/approval-queue", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchApprovalQueue: server.readQueue,
  fetchPendingApprovalCount: server.readCount,
}));

const APPROVER = { crmRole: "approver" };
const NOTE =
  "Nothing is sent until an approver decides. Any change to a draft asks again.";

const todayAt = (hours: number, minutes: number) => {
  const date = new Date();
  date.setHours(hours, minutes, 0, 0);
  return date;
};

const buildDraft = (
  draftId: number,
  overrides: Partial<ApprovalQueueItem> = {},
): ApprovalQueueItem => ({
  draftId,
  versionNumber: 1,
  recipientCount: 1,
  addressPreview: [`person-${draftId}@example.com`],
  subject: `Subject ${draftId}`,
  preparedAt: todayAt(8, 12).toISOString(),
  preparer: "Grok Bot",
  decision: null,
  ...overrides,
});

const DRAFTS = [
  buildDraft(14, {
    recipientCount: 3,
    addressPreview: [
      "marcus.webb@example.com",
      "dana.ruiz@example.com",
      "office@example.com",
    ],
    subject: "Intro for the anesthesia group",
  }),
  buildDraft(13, {
    addressPreview: ["lena.ortiz@example.com"],
    subject: "Following up on our call",
    preparedAt: subDays(new Date(), 1).toISOString(),
    preparer: "Sam Patel",
  }),
  buildDraft(12),
];

const queueOf = (pending: ApprovalQueueItem[]): ApprovalQueueData => ({
  pending,
  decided: [],
});

const renderBand = (
  variant: "desktop" | "phone",
  identity: { crmRole?: string; actorType?: string } = APPROVER,
) =>
  render(
    <MemoryRouter>
      <CoreAdminContext
        i18nProvider={i18nProvider}
        authProvider={{
          ...createTestAuthProvider(),
          getIdentity: async () => ({ id: 1, ...identity }),
        }}
      >
        <DecisionBand variant={variant} />
      </CoreAdminContext>
    </MemoryRouter>,
  );

const heading = (name: string) => page.getByRole("heading", { name });
const link = (name: string) => page.getByRole("link", { name, exact: true });

beforeEach(async () => {
  await page.viewport(1280, 800);
  server.readQueue.mockReset().mockResolvedValue(queueOf(DRAFTS));
  server.readCount.mockReset().mockResolvedValue(DRAFTS.length);
});

afterEach(async () => {
  await i18nProvider.changeLocale("en");
});

describe("DecisionBand", () => {
  it.each(["desktop", "phone"] as const)(
    "shows the slim row on %s when no draft is pending",
    async (variant) => {
      server.readQueue.mockResolvedValue(queueOf([]));

      await renderBand(variant);

      await expect
        .element(page.getByText("No drafts are waiting for approval."))
        .toBeVisible();
      await expect
        .element(link("See decided drafts"))
        .toHaveAttribute("href", "/approvals");
      expect(page.getByRole("heading").elements()).toHaveLength(0);
    },
  );

  it.each(["desktop", "phone"] as const)(
    "writes the heading in the singular on %s for one pending draft",
    async (variant) => {
      server.readQueue.mockResolvedValue(queueOf([buildDraft(1)]));

      await renderBand(variant);

      await expect
        .element(heading("1 draft needs your decision"))
        .toBeVisible();
    },
  );

  it("lists three pending drafts with recipients, preparer and a review link", async () => {
    await renderBand("desktop");

    await expect.element(heading("3 drafts need your decision")).toBeVisible();
    await expect.element(page.getByText(NOTE)).toBeVisible();
    const rows = page.getByRole("listitem");
    await expect
      .element(rows.nth(0))
      .toHaveTextContent(
        "Intro for the anesthesia group3 recipients: marcus.webb@example.com and 2 moreGrok Bot, 8:12 AMReview",
      );
    await expect
      .element(rows.nth(1))
      .toHaveTextContent(
        "Following up on our call1 recipient: lena.ortiz@example.comSam Patel, yesterdayReview",
      );
    const hrefs = link("Review")
      .elements()
      .map((element) => element.getAttribute("href"));
    expect(hrefs).toEqual(["/approvals/14", "/approvals/13", "/approvals/12"]);
  });

  it("counts four pending drafts and leads to the one it does not show", async () => {
    server.readQueue.mockResolvedValue(queueOf([buildDraft(15), ...DRAFTS]));

    await renderBand("desktop");

    await expect.element(heading("4 drafts need your decision")).toBeVisible();
    expect(page.getByRole("listitem").elements()).toHaveLength(3);
    await expect.element(page.getByText("Subject 15")).toBeVisible();
    await expect.element(page.getByText("Subject 12")).not.toBeInTheDocument();
    await expect
      .element(link("All approvals"))
      .toHaveAttribute("href", "/approvals");
  });

  it("shows the full count when the queue holds more drafts than it loads", async () => {
    const loaded = Array.from({ length: 50 }, (_, index) =>
      buildDraft(100 - index),
    );
    server.readQueue.mockResolvedValue(queueOf(loaded));
    server.readCount.mockResolvedValue(72);

    await renderBand("desktop");

    await expect.element(heading("72 drafts need your decision")).toBeVisible();
  });

  it("shows only the newest draft on a phone", async () => {
    await renderBand("phone");

    await expect.element(heading("3 drafts need your decision")).toBeVisible();
    await expect
      .element(page.getByText("3 recipients, prepared by Grok Bot at 8:12 AM"))
      .toBeVisible();
    await expect
      .element(page.getByText("Following up on our call"))
      .not.toBeInTheDocument();
    await expect
      .element(link("Review drafts"))
      .toHaveAttribute("href", "/approvals");
  });

  it.each([
    [
      "yesterday",
      subDays(new Date(), 1),
      "1 recipient, prepared by Grok Bot yesterday",
    ],
    [
      "in an earlier year",
      new Date(2020, 2, 5),
      "1 recipient, prepared by Grok Bot on Mar 5, 2020",
    ],
  ])(
    "says on a phone that a draft was prepared %s",
    async (_, preparedAt, expected) => {
      server.readQueue.mockResolvedValue(
        queueOf([buildDraft(1, { preparedAt: preparedAt.toISOString() })]),
      );

      await renderBand("phone");

      await expect.element(page.getByText(expected)).toBeVisible();
    },
  );

  it.each([
    ["a member", {}],
    ["an agent with the approver role", { ...APPROVER, actorType: "agent" }],
  ])(
    "offers %s to open the drafts, not to review them",
    async (_, identity) => {
      const desktop = await renderBand("desktop", identity);
      await expect
        .element(heading("3 drafts are waiting for an approver"))
        .toBeVisible();
      expect(link("Open").elements()).toHaveLength(3);
      expect(link("Review").elements()).toHaveLength(0);
      await desktop.unmount();

      await renderBand("phone", identity);
      await expect
        .element(heading("3 drafts are waiting for an approver"))
        .toBeVisible();
      await expect.element(link("Open drafts")).toBeVisible();
    },
  );

  it.each([
    ["desktop", 1144, 269],
    ["phone", 358, 188],
  ] as const)(
    "holds the height of the loaded band on %s while loading",
    async (variant, width, height) => {
      server.readQueue.mockReturnValue(new Promise(() => {}));
      await page.viewport(width, 800);

      const screen = await renderBand(variant);

      const band = screen.getByRole("status", { name: "Loading drafts" });
      await expect.element(band).toHaveAttribute("aria-busy", "true");
      expect(
        band.element().querySelectorAll('[data-slot="skeleton"]').length,
      ).toBeGreaterThan(0);
      expect(band.element().getBoundingClientRect().height).toBe(height);
    },
  );

  it("loads the drafts again with Retry and keeps the keyboard focus", async () => {
    server.readQueue.mockRejectedValueOnce(new Error("offline"));
    const screen = await renderBand("desktop");
    await expect
      .element(
        page.getByRole("alert").getByText("Approvals could not be loaded."),
      )
      .toBeVisible();

    await userEvent.tab();
    await userEvent.keyboard("{Enter}");

    await expect.element(heading("3 drafts need your decision")).toBeVisible();
    await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
    expect(screen.container.contains(document.activeElement)).toBe(true);
  });

  it("speaks French", async () => {
    await i18nProvider.changeLocale("fr");

    await renderBand("desktop");

    await expect
      .element(heading("3 brouillons attendent votre décision"))
      .toBeVisible();
    await expect
      .element(
        page.getByText("3 destinataires : marcus.webb@example.com et 2 autres"),
      )
      .toBeVisible();
  });
});

describe("Today", () => {
  const data = {
    contacts: [buildContact()],
    contact_notes: [
      {
        id: 1,
        contact_id: 1,
        text: "Called",
        date: "2025-01-02T10:00:00.000Z",
        sales_id: 0,
        status: "warm",
        attachments: [],
      } as unknown as ContactNote,
    ],
  };

  it.each([
    ["desktop", Dashboard, 1280],
    ["phone", MobileDashboard, 390],
  ] as const)(
    "puts the band after the title and before every card on %s",
    async (_, Page, width) => {
      await page.viewport(width, 844);

      await render(
        <StoryWrapper data={data}>
          <Page />
        </StoryWrapper>,
      );

      await expect
        .element(heading("3 drafts are waiting for an approver"))
        .toBeVisible();
      const today = new Date().toLocaleDateString("en", {
        weekday: "long",
        month: "long",
        day: "numeric",
      });
      await expect.element(page.getByText(today)).toBeVisible();
      await expect.element(heading("Latest Activity")).toBeVisible();
      const titles = page
        .getByRole("heading")
        .elements()
        .map((element) => element.textContent);
      const start = titles.indexOf("Today");
      expect(titles[start + 1]).toBe("3 drafts are waiting for an approver");
      expect(titles.length).toBeGreaterThan(start + 2);
    },
  );

  it.each([
    ["desktop", Dashboard, 1280],
    ["phone", MobileDashboard, 390],
  ] as const)(
    "shows the drafts on %s before the other records have loaded",
    async (_, Page, width) => {
      await page.viewport(width, 844);

      await render(
        <StoryWrapper
          data={data}
          dataProvider={{ getList: () => new Promise(() => {}) }}
        >
          <Page />
        </StoryWrapper>,
      );

      await expect
        .element(heading("3 drafts are waiting for an approver"))
        .toBeVisible();
      await expect.element(heading("Latest Activity")).not.toBeInTheDocument();
    },
  );

  it("keeps the setup steps of an empty workspace", async () => {
    await render(
      <StoryWrapper>
        <Dashboard />
      </StoryWrapper>,
    );

    await expect.element(heading("What's next?")).toBeVisible();
    await expect
      .element(heading("3 drafts are waiting for an approver"))
      .not.toBeInTheDocument();
  });
});
