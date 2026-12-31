import { addDays, set } from "date-fns";
import type { ReactNode } from "react";
import { useLocation } from "react-router";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import { buildContact, StoryWrapper } from "@/test/StoryWrapper";
import { resolveColor } from "@/test/themeColors";
import pack from "../../../../docs/design/crm-redesign/regions.json";
import { MobileTasksList } from "../tasks/MobileTasksList";
import type { ContactNote, Task } from "../types";
import { MobileDashboard } from "./MobileDashboard";

const server = vi.hoisted(() => {
  window._atomicCrmConfig = {
    supabaseUrl: "http://crm.invalid",
    supabasePublishableKey: "test-key",
  };
  return {
    readQueue: vi.fn<() => Promise<unknown>>(),
  };
});
vi.mock("../providers/supabase/approval-queue", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchApprovalQueue: server.readQueue,
}));

const WEDNESDAY = new Date(2026, 11, 30, 10, 5);
const TAB_BAR_HEIGHT = 73;
const UNBROKEN = "Synthetic".repeat(30);

const contacts = [
  buildContact({ id: 1, first_name: "Marcus", last_name: "Webb" }),
  buildContact({ id: 2, first_name: "Dana", last_name: "Ruiz" }),
  buildContact({ id: 3, first_name: "Lena", last_name: "Ortiz" }),
  buildContact({ id: 4, first_name: "Priya", last_name: "Nair" }),
];
const note: ContactNote = {
  id: 1,
  contact_id: 1,
  text: "Synthetic note",
  date: "2025-01-02T10:00:00.000Z",
  sales_id: 0,
  status: "warm",
};
const draft = {
  draftId: 14,
  versionNumber: 1,
  recipientCount: 3,
  addressPreview: ["marcus.webb@example.com"],
  subject: "Intro for the anesthesia group",
  preparedAt: set(WEDNESDAY, { hours: 8, minutes: 12 }).toISOString(),
  preparer: "Grok Bot",
  decision: null,
};

const buildTask = (
  id: number,
  daysFromNow: number,
  overrides: Partial<Task> = {},
  hours = 14,
): Task => ({
  id,
  contact_id: 1,
  sales_id: 0,
  type: "call",
  text: `Follow-up ${id}`,
  due_date: set(addDays(WEDNESDAY, daysFromNow), {
    hours,
    minutes: 0,
  }).toISOString(),
  ...overrides,
});

const DESIGN_TASKS = [
  buildTask(1, -2, { text: "Confirm who signs for the group" }),
  buildTask(2, -1, {
    contact_id: 2,
    type: "verify-practice-contact",
    text: "Check the shared inbox still reaches billing",
  }),
  buildTask(3, 0, {
    contact_id: 3,
    type: "demo",
    text: "Walk through the offer brief",
  }),
  buildTask(
    4,
    0,
    { contact_id: 4, type: "email", text: "Send the fee summary" },
    17,
  ),
  buildTask(5, 2),
];

const Location = ({ children }: { children: ReactNode }) => (
  <>
    {children}
    <output aria-label="Path">{useLocation().pathname}</output>
  </>
);

const renderPhone = (
  tasks: Task[],
  { screen = <MobileDashboard /> }: { screen?: ReactNode } = {},
) =>
  render(
    <StoryWrapper
      data={{ contacts, contact_notes: [note], tasks }}
      authProvider={{
        getIdentity: async () => ({ id: 0, crmRole: "approver" }) as never,
      }}
      layout={Location}
    >
      {screen}
    </StoryWrapper>,
  );

const card = () => document.querySelector('[data-region="follow-ups"]')!;
const readHeadingsAndRows = () =>
  [...document.querySelectorAll("main :is(h3, li:has([type=checkbox]))")].map(
    (element) =>
      element.matches("h3")
        ? element.textContent
        : [
            ...element.querySelectorAll("button > span > span, :scope > span"),
          ].map((part) => part.textContent),
  );
const doneBox = (text: string) =>
  page.getByRole("checkbox", { name: `Mark done: ${text}` });

describe("Follow-ups on phones", () => {
  beforeEach(async () => {
    await page.viewport(390, 844);
    vi.useFakeTimers({ now: WEDNESDAY, toFake: ["Date"] });
    server.readQueue.mockReset().mockResolvedValue({
      pending: [draft, { ...draft, draftId: 13 }, { ...draft, draftId: 12 }],
      decided: [],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("puts the Today card where the design has it", async () => {
    await renderPhone(DESIGN_TASKS);
    await expect.element(page.getByText("Email with Priya Nair")).toBeVisible();
    await expect
      .element(page.getByText("3 drafts need your decision"))
      .toBeVisible();
    await document.fonts.ready;

    const { x, y, width, height } = card().getBoundingClientRect();

    [x, y, width, height].forEach((value, index) =>
      expect(value).toBeCloseTo(
        pack["phone-today"].regions["follow-ups"][index],
        1,
      ),
    );
  });

  it("clears the tab bar when the Today card is scrolled into view", async () => {
    await renderPhone(DESIGN_TASKS);
    await expect.element(page.getByText("Latest Activity")).toBeVisible();

    card().scrollIntoView({ block: "nearest" });

    expect(card().getBoundingClientRect().bottom).toBeLessThanOrEqual(
      window.innerHeight - TAB_BAR_HEIGHT,
    );
    window.scrollTo(0, 0);
  });

  it("lists what is due on Today and links to every follow-up", async () => {
    await renderPhone(DESIGN_TASKS);

    await expect
      .poll(readHeadingsAndRows)
      .toEqual([
        "Overdue 2",
        ["Confirm who signs for the group", "Call with Marcus Webb", "Dec 28"],
        [
          "Check the shared inbox still reaches billing",
          "Verify practice contact with Dana Ruiz",
          "Dec 29",
        ],
        "Today 2",
        ["Walk through the offer brief", "Demo with Lena Ortiz", "2:00 PM"],
        ["Send the fee summary", "Email with Priya Nair", "5:00 PM"],
      ]);
    await page.getByRole("link", { name: "See all" }).click();
    await expect
      .element(page.getByLabelText("Path"))
      .toHaveTextContent("/tasks");
  });

  it("shows the next group on Today when nothing is due yet", async () => {
    await renderPhone([buildTask(1, 1), buildTask(2, 2)]);

    await expect
      .poll(readHeadingsAndRows)
      .toEqual([
        "Tomorrow 1",
        ["Follow-up 1", "Call with Marcus Webb", "Thu, Dec 31"],
      ]);
  });

  it("lists a follow-up without a due date under Later, with no date", async () => {
    await renderPhone([buildTask(1, 0, { due_date: null })], {
      screen: <MobileTasksList />,
    });

    await expect
      .poll(readHeadingsAndRows)
      .toEqual(["Later 1", ["Follow-up 1", "Call with Marcus Webb"]]);
  });

  it("lists all five groups in order on the follow-ups page", async () => {
    await renderPhone(
      [
        buildTask(1, 12),
        buildTask(2, 0, { type: "none" }),
        buildTask(3, -2),
        buildTask(4, 2),
        buildTask(5, 1),
        buildTask(6, 0, { sales_id: 99 }),
        buildTask(7, 0, { done_date: WEDNESDAY.toISOString() }),
      ],
      { screen: <MobileTasksList /> },
    );

    await expect
      .poll(readHeadingsAndRows)
      .toEqual([
        "Overdue 1",
        ["Follow-up 3", "Call with Marcus Webb", "Dec 28"],
        "Today 1",
        ["Follow-up 2", "With Marcus Webb", "2:00 PM"],
        "Tomorrow 1",
        ["Follow-up 5", "Call with Marcus Webb", "Thu, Dec 31"],
        "This week 1",
        ["Follow-up 4", "Call with Marcus Webb", "Fri, Jan 1"],
        "Later 1",
        ["Follow-up 1", "Call with Marcus Webb", "Jan 11"],
      ]);
  });

  it("colors only overdue headings and due labels orange", async () => {
    await renderPhone(DESIGN_TASKS);
    await expect.poll(readHeadingsAndRows).toHaveLength(6);

    const orange = [...card().querySelectorAll("h3, li span")]
      .filter(
        (element) =>
          getComputedStyle(element).color === resolveColor("--chip-orange-fg"),
      )
      .map((element) => element.textContent);

    expect(orange).toEqual(["Overdue 2", "Dec 28", "Dec 29"]);
  });

  it("marks done from anywhere in the 44 px checkbox area, with Undo", async () => {
    await renderPhone([buildTask(1, 0), buildTask(2, 0)]);
    await expect.element(doneBox("Follow-up 1")).toBeVisible();
    const target = doneBox("Follow-up 1").element().closest("label")!;
    const { width, height, left, top } = target.getBoundingClientRect();
    expect([width, height]).toEqual([44, 44]);

    (
      document.elementFromPoint(left + 2, top + 2) as HTMLElement | null
    )?.click();

    await expect.element(page.getByText("Follow-up marked done")).toBeVisible();
    await expect.element(doneBox("Follow-up 1")).not.toBeInTheDocument();
    await expect.element(doneBox("Follow-up 2")).toBeVisible();
    await page.getByRole("button", { name: "Undo" }).click();
    await expect.element(doneBox("Follow-up 1")).toBeVisible();
  });

  it("opens the edit sheet from the text and shows the saved change", async () => {
    await renderPhone([buildTask(1, 0)]);
    await expect.element(doneBox("Follow-up 1")).toBeVisible();
    expect(
      page.getByRole("button", { name: "Follow-up actions" }).query(),
    ).toBeNull();

    await page.getByRole("button", { name: /^Follow-up 1/ }).click();
    await page
      .getByRole("dialog")
      .getByLabelText(/description/i)
      .fill("Call the office");
    await page.getByRole("button", { name: "Save" }).click();

    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    await expect.element(doneBox("Call the office")).toBeVisible();
  });

  it.each([
    ["Today", <MobileDashboard />],
    ["the follow-ups page", <MobileTasksList />],
  ])(
    "shows the empty line and opens the create sheet on %s",
    async (_, screen) => {
      await renderPhone([], { screen });
      await expect.element(page.getByText("No follow-ups yet")).toBeVisible();

      await page.getByRole("button", { name: "Add follow-up" }).click();

      await expect
        .element(page.getByRole("dialog", { name: "Create task" }))
        .toBeVisible();
    },
  );

  it.each([320, 390, 1920])(
    "never scrolls sideways at %d px",
    async (width) => {
      await page.viewport(width, 844);
      await renderPhone([
        buildTask(1, -1, { text: UNBROKEN }),
        buildTask(2, 0, { type: UNBROKEN }),
      ]);
      await expect.poll(readHeadingsAndRows).toHaveLength(4);

      const { scrollWidth } = document.documentElement;

      expect(scrollWidth).toBeLessThanOrEqual(width);
      expect(card().scrollWidth).toBeLessThanOrEqual(card().clientWidth);
    },
  );
});
