import { type AuthProvider, useRefresh } from "ra-core";
import { useLocation } from "react-router";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { buildCompany, buildDeal, StoryWrapper } from "@/test/StoryWrapper";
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
  buildTask(8, NOW, { due_date: null }),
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

const PROVIDER_COUNT = 54;
const RCM_COUNT = 7;
const COMPANIES = Array.from(
  { length: PROVIDER_COUNT + RCM_COUNT },
  (_, index) =>
    buildCompany({
      id: index + 1,
      name: `Synthetic company ${index + 1}`,
      company_type: index < PROVIDER_COUNT ? "provider" : "rcm",
    }),
);

const CurrentPath = () => (
  <output aria-label="Current path">{useLocation().pathname}</output>
);

const RefreshButton = () => {
  const refresh = useRefresh();
  return <button onClick={refresh}>Refresh everything</button>;
};

const renderMorePage = ({
  authProvider,
  dataProvider,
  tasks = TASKS,
}: {
  tasks?: Task[];
  authProvider?: Partial<AuthProvider>;
  dataProvider?: React.ComponentProps<typeof StoryWrapper>["dataProvider"];
} = {}) =>
  render(
    <StoryWrapper
      authProvider={{ getIdentity: async () => VIEWER, ...authProvider }}
      data={{ companies: COMPANIES, deals: DEALS, tasks }}
      dataProvider={dataProvider}
      initialEntries={["/more"]}
      layout={({ children }) => (
        <>
          {children}
          <CurrentPath />
          <RefreshButton />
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

  it("shows the follow-up, company, deal, campaign and account rows with their counts", async () => {
    const screen = await renderMorePage();

    await expect.element(screen.getByText("2 overdue, 2 today")).toBeVisible();
    await expect
      .element(screen.getByText("54 providers, 7 RCM companies"))
      .toBeVisible();
    await expect.element(screen.getByText("6 open")).toBeVisible();
    await expect.element(screen.getByText("Riley Chen")).toBeVisible();
    const cards = screen.getByRole("list").elements() as HTMLElement[];
    expect(cards.map((card) => card.innerText.split(/\n+/))).toEqual([
      [
        ...["Follow-ups", "2 overdue, 2 today"],
        ...["Companies", "54 providers, 7 RCM companies"],
        ...["Deals", "6 open"],
        "Campaigns",
      ],
      [
        ...["Profile", "Riley Chen"],
        ...["Settings", "Theme and preferences"],
        ...["Sign out", "End this session"],
      ],
      ["Google connections", "Gmail, Calendar and Drive"],
    ]);
    const rows = screen.getByRole("listitem").elements();
    expect(rows.map((row) => row.getBoundingClientRect().height)).toEqual(
      Array(8).fill(ROW_HEIGHT),
    );
  });

  it("counts the open follow-ups that come after more than 1,000 completed ones", async () => {
    const completed = Array.from({ length: 1001 }, (_, index) =>
      buildTask(index + 100, new Date(2026, 10, 1), {
        done_date: new Date(2026, 10, 2).toISOString(),
      }),
    );

    const screen = await renderMorePage({ tasks: [...completed, ...TASKS] });

    await expect.element(screen.getByText("2 overdue, 2 today")).toBeVisible();
  });

  it("counts more than 1,000 open follow-ups after more than 1,000 completed ones", async () => {
    const completed = Array.from({ length: 1001 }, (_, index) =>
      buildTask(index + 1, new Date(2026, 10, 1), {
        done_date: new Date(2026, 10, 2).toISOString(),
      }),
    );
    const overdue = Array.from({ length: 1001 }, (_, index) =>
      buildTask(index + 1002, new Date(2026, 11, 1)),
    );

    const screen = await renderMorePage({ tasks: [...completed, ...overdue] });

    await expect
      .element(screen.getByText(/^1,?001 overdue, 0 today$/))
      .toBeVisible();
  });

  it("hides the follow-up count line when a refresh of the identity fails", async () => {
    let isFailing = false;
    const screen = await renderMorePage({
      authProvider: {
        getIdentity: async () => {
          if (isFailing) throw new Error("Synthetic failure");
          return VIEWER;
        },
      },
    });
    await expect.element(screen.getByText("2 overdue, 2 today")).toBeVisible();

    isFailing = true;
    await screen.getByRole("button", { name: "Refresh everything" }).click();

    await expect
      .element(screen.getByText("2 overdue, 2 today"), {
        timeout: RETRIES_TIMEOUT_MS,
      })
      .not.toBeInTheDocument();
    const link = screen.getByRole("link", { name: "Follow-ups" });
    expect(link.element().textContent).toBe("Follow-ups");
    await expect.element(screen.getByText("6 open")).toBeVisible();
  });

  it("hides the follow-up count line when the identity cannot be loaded", async () => {
    const screen = await renderMorePage({
      authProvider: {
        getIdentity: async () => {
          throw new Error("Synthetic failure");
        },
      },
    });
    const link = screen.getByRole("link", { name: "Follow-ups" });
    await expect.element(screen.getByText("6 open")).toBeVisible();

    await expect
      .poll(() => offsetFromCenter(link.getByText("Follow-ups").element()), {
        timeout: RETRIES_TIMEOUT_MS,
      })
      .toBeLessThan(1);
    expect(link.element().textContent).toBe("Follow-ups");
  });

  it.each([
    { name: /^Follow-ups/, path: "/tasks" },
    { name: /^Companies/, path: "/companies" },
    { name: /^Deals/, path: "/deals" },
    { name: /^Campaigns/, path: "/campaigns" },
    { name: /^Profile/, path: "/profile" },
    { name: /^Settings/, path: "/settings" },
    { name: /^Google connections/, path: "/settings/google" },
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

    expect(followUps.element().textContent).toBe("Follow-ups");
    for (const name of ["Companies", "Deals"]) {
      const link = screen.getByRole("link", { name });
      expect(link.element().textContent).toBe(name);
    }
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
      { name: "Companies", path: "/companies" },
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
