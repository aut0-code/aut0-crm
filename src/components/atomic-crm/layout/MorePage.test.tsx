import type { AuthProvider } from "ra-core";
import { useLocation } from "react-router";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { buildDeal, StoryWrapper } from "@/test/StoryWrapper";
import type { Task } from "../types";

const NOW = new Date(2026, 11, 30, 10, 5);
const VIEWER = { id: 0, fullName: "Riley Chen" };
const ROW_HEIGHT = 60;
// React Query retries a failed request three times before it reports the error.
const RETRIES_TIMEOUT_MS = 12_000;

const buildTask = (id: number, dueDate: Date, overrides = {}) =>
  ({
    id,
    contact_id: 1,
    sales_id: VIEWER.id,
    type: "call",
    text: "Synthetic follow-up",
    due_date: dueDate.toISOString(),
    done_date: null,
    ...overrides,
  }) as Task;

const TASKS = [
  buildTask(1, new Date(2026, 11, 28, 10)),
  buildTask(2, new Date(2026, 11, 29, 10)),
  buildTask(3, new Date(2026, 11, 30, 14)),
  buildTask(4, new Date(2026, 11, 30, 17)),
  buildTask(5, new Date(2027, 0, 1, 10)),
  buildTask(6, new Date(2026, 11, 28, 10), { done_date: NOW.toISOString() }),
  buildTask(7, new Date(2026, 11, 28, 10), { sales_id: 1 }),
];

const DEALS = [
  ...["initial", "initial", "initial"],
  ...["in-discussion", "in-discussion", "in-discussion"],
  ...["won", "won", "won", "lost", "lost"],
]
  .map((stage, index) => buildDeal({ id: index + 1, index, stage }))
  .concat(
    buildDeal({
      id: 12,
      index: 12,
      stage: "initial",
      archived_at: NOW.toISOString(),
    }),
  );

const CurrentPath = () => (
  <output aria-label="Current path">{useLocation().pathname}</output>
);

const renderMorePage = ({
  authProvider,
  dataProvider,
}: {
  authProvider?: Partial<AuthProvider>;
  dataProvider?: React.ComponentProps<typeof StoryWrapper>["dataProvider"];
} = {}) =>
  render(
    <StoryWrapper
      authProvider={{ getIdentity: async () => VIEWER, ...authProvider }}
      data={{ deals: DEALS, tasks: TASKS }}
      dataProvider={dataProvider}
      initialEntries={["/more"]}
      layout={({ children }) => (
        <>
          {children}
          <CurrentPath />
        </>
      )}
    >
      <p>Dashboard page</p>
    </StoryWrapper>,
  );

describe("MorePage", () => {
  beforeEach(async () => {
    vi.setSystemTime(NOW);
    await page.viewport(390, 844);
  });

  afterEach(async () => {
    vi.useRealTimers();
    await page.viewport(1280, 800);
  });

  it("shows the follow-up, deal and account rows with their counts", async () => {
    const screen = await renderMorePage();

    await expect.element(screen.getByText("2 overdue, 2 today")).toBeVisible();
    await expect.element(screen.getByText("6 open")).toBeVisible();
    await expect.element(screen.getByText("Riley Chen")).toBeVisible();
    const cards = screen.getByRole("list").elements() as HTMLElement[];
    expect(cards.map((card) => card.innerText.split(/\n+/))).toEqual([
      ["Follow-ups", "2 overdue, 2 today", "Deals", "6 open"],
      [
        ...["Profile", "Riley Chen"],
        ...["Settings", "Theme and preferences"],
        ...["Sign out", "End this session"],
      ],
    ]);
    const rows = screen.getByRole("listitem").elements();
    expect(rows.map((row) => row.getBoundingClientRect().height)).toEqual(
      Array(5).fill(ROW_HEIGHT),
    );
  });

  it("leaves the Companies row out until the phone company list exists", async () => {
    const screen = await renderMorePage();

    await expect.element(screen.getByText("6 open")).toBeVisible();
    expect(screen.getByText(/compan/i).query()).toBeNull();
  });

  it.each([
    { name: /^Follow-ups/, path: "/tasks" },
    { name: /^Deals/, path: "/deals" },
    { name: /^Profile/, path: "/profile" },
    { name: /^Settings/, path: "/settings" },
  ])("each row opens its page: $path", async ({ name, path }) => {
    const screen = await renderMorePage();

    await screen.getByRole("link", { name }).click();

    await expect
      .element(screen.getByLabelText("Current path"))
      .toHaveTextContent(path);
    expect(screen.getByText("End this session").query()).toBeNull();
  });

  it("sign out ends the session", async () => {
    let hasSession = true;
    const screen = await renderMorePage({
      authProvider: {
        checkAuth: async () => {
          if (!hasSession) throw new Error("Not authenticated");
        },
        logout: async () => {
          hasSession = false;
        },
      },
    });

    await screen.getByRole("button", { name: /^Sign out/ }).click();

    await expect
      .element(screen.getByRole("button", { name: "Sign in" }))
      .toBeVisible();
    expect(hasSession).toBe(false);
  });

  it("shows no count while loading, and the row still opens its page", async () => {
    const screen = await renderMorePage({
      dataProvider: { getList: () => new Promise<never>(() => {}) },
    });
    const followUps = screen.getByRole("link", { name: "Follow-ups" });
    await expect.element(screen.getByText("Riley Chen")).toBeVisible();

    const deals = screen.getByRole("link", { name: "Deals" });
    expect(followUps.element().textContent).toBe("Follow-ups");
    expect(deals.element().textContent).toBe("Deals");
    await followUps.click();

    await expect
      .element(screen.getByLabelText("Current path"))
      .toHaveTextContent("/tasks");
  });

  it("hides the count line after an error and keeps the link", async () => {
    const screen = await renderMorePage({
      dataProvider: {
        getList: async () => {
          throw new Error("Synthetic failure");
        },
      },
    });

    for (const { name, path } of [
      { name: "Follow-ups", path: "/tasks" },
      { name: "Deals", path: "/deals" },
    ]) {
      const link = screen.getByRole("link", { name });
      await expect
        .poll(() => offsetFromCenter(link.getByText(name).element()), {
          timeout: RETRIES_TIMEOUT_MS,
        })
        .toBeLessThan(1);
      await expect.element(link).toHaveAttribute("href", path);
      expect(link.element().getBoundingClientRect().height).toBe(ROW_HEIGHT);
    }
  });
});

const offsetFromCenter = (label: Element) => {
  const center = (element: Element) => {
    const { top, height } = element.getBoundingClientRect();
    return top + height / 2;
  };
  return Math.abs(center(label) - center(label.closest("a")!));
};
