import { useQueryClient } from "@tanstack/react-query";
import { addDays, set } from "date-fns";
import type { DataProvider } from "ra-core";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import { buildContact, StoryWrapper } from "@/test/StoryWrapper";
import { resolveColor } from "@/test/themeColors";
import type { Task } from "../types";
import { TasksList } from "./TasksList";

const WEDNESDAY = new Date(2026, 11, 30, 10, 5);
const ERROR = "Could not mark the follow-up done.";

const marcus = buildContact({
  id: 1,
  first_name: "Marcus",
  last_name: "Webb",
});

const buildTask = (
  id: number,
  daysFromNow: number,
  overrides: Partial<Task> = {},
): Task => ({
  id,
  contact_id: marcus.id,
  sales_id: 0,
  type: "call",
  text: `Follow-up ${id}`,
  due_date: set(addDays(WEDNESDAY, daysFromNow), {
    hours: 14,
    minutes: 0,
  }).toISOString(),
  ...overrides,
});

const CardWithoutQueryRetries = () => {
  useQueryClient().setDefaultOptions({ queries: { retry: false } });
  return <TasksList />;
};

const renderCard = (tasks: Task[], dataProvider?: Partial<DataProvider>) =>
  render(
    <StoryWrapper
      data={{ contacts: [marcus], tasks }}
      dataProvider={dataProvider as never}
    >
      <CardWithoutQueryRetries />
    </StoryWrapper>,
  );

type Screen = Awaited<ReturnType<typeof renderCard>>;

const markDone = (screen: Screen, text: string) =>
  screen.getByRole("checkbox", { name: `Mark done: ${text}` }).click();

const readHeadingsAndRows = () =>
  [...document.querySelectorAll('[data-region="follow-ups"] :is(h3, li)')].map(
    (element) =>
      element.matches("h3")
        ? element.textContent
        : [...element.querySelectorAll(":scope > div > span, :scope > span")]
            .map((part) => part.textContent)
            .join(" | "),
  );

const colorOf = (screen: Screen, text: string) =>
  getComputedStyle(screen.getByText(text, { exact: true }).element()).color;

describe("Follow-ups card", () => {
  beforeEach(async () => {
    await page.viewport(1440, 900);
    vi.useFakeTimers({ now: WEDNESDAY, toFake: ["Date"] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("lists groups in order with their counts and hides empty ones", async () => {
    await renderCard([
      buildTask(1, 12),
      buildTask(2, 0),
      buildTask(3, -2),
      buildTask(4, 2),
      buildTask(5, -1),
      buildTask(6, -3, { done_date: WEDNESDAY.toISOString() }),
      buildTask(7, 0, { sales_id: 99 }),
    ]);

    await expect
      .poll(readHeadingsAndRows)
      .toEqual([
        "Overdue 2",
        "Follow-up 3 | Call with Marcus Webb | Dec 28",
        "Follow-up 5 | Call with Marcus Webb | Dec 29",
        "Today 1",
        "Follow-up 2 | Call with Marcus Webb | 2:00 PM",
        "This week 1",
        "Follow-up 4 | Call with Marcus Webb | Fri, Jan 1",
        "Later 1",
        "Follow-up 1 | Call with Marcus Webb | Jan 11",
      ]);
  });

  it.each([
    ["none", "With Marcus Webb"],
    ["", "With Marcus Webb"],
    ["demo", "Demo with Marcus Webb"],
  ])("reads type %j as %s", async (type, expected) => {
    await renderCard([buildTask(1, 0, { type })]);

    await expect
      .poll(readHeadingsAndRows)
      .toEqual(["Today 1", `Follow-up 1 | ${expected} | 2:00 PM`]);
  });

  it("lists a follow-up without a due date under Later, with no date", async () => {
    await renderCard([buildTask(1, 0, { due_date: null }), buildTask(2, -1)]);

    await expect
      .poll(readHeadingsAndRows)
      .toEqual([
        "Overdue 1",
        "Follow-up 2 | Call with Marcus Webb | Dec 29",
        "Later 1",
        "Follow-up 1 | Call with Marcus Webb",
      ]);
  });

  it("removes a follow-up marked done and puts it back on Undo", async () => {
    const update = vi.fn();
    const screen = await renderCard([buildTask(1, 0), buildTask(2, 0)], {
      update,
    });
    await expect.poll(readHeadingsAndRows).toHaveLength(3);
    await expect
      .element(screen.getByRole("link", { name: "Marcus Webb" }).first())
      .toBeVisible();
    const before = readHeadingsAndRows();

    await markDone(screen, "Follow-up 1");

    await expect
      .element(screen.getByText("Follow-up marked done"))
      .toBeVisible();
    expect(readHeadingsAndRows()).toEqual([
      "Today 1",
      "Follow-up 2 | Call with Marcus Webb | 2:00 PM",
    ]);
    await screen.getByRole("button", { name: "Undo" }).click();
    await expect.poll(readHeadingsAndRows).toEqual(before);
    await expect
      .element(screen.getByText("Follow-up marked done"))
      .not.toBeInTheDocument();
    expect(update).not.toHaveBeenCalled();
  });

  it("keeps a follow-up done after the toast closes and the card reloads", async () => {
    let task = buildTask(1, 0);
    const update = vi.fn(async (_resource, { data }) => {
      task = { ...task, ...data };
      return { data: task } as never;
    });
    const provider: Partial<DataProvider> = {
      getList: async () => ({ data: [task], total: 1 }) as never,
      update,
    };
    const screen = await renderCard([], provider);
    await markDone(screen, "Follow-up 1");

    await screen.getByRole("button", { name: "Close toast" }).click();

    await expect.poll(() => task.done_date).toBe(WEDNESDAY.toISOString());
    expect(update).toHaveBeenCalledTimes(1);
    await screen.unmount();
    const reloaded = await renderCard([], provider);
    await expect.element(reloaded.getByText("No follow-ups yet")).toBeVisible();
  });

  it("puts the row back with an error when the save fails", async () => {
    const screen = await renderCard([buildTask(1, -1)], {
      update: async () => {
        throw new Error("Synthetic failure");
      },
    });
    await expect.element(screen.getByText("Marcus Webb")).toBeVisible();
    const before = readHeadingsAndRows();
    await markDone(screen, "Follow-up 1");
    await expect.poll(readHeadingsAndRows).toEqual([]);

    await screen.getByRole("button", { name: "Close toast" }).click();

    await expect.element(screen.getByText(ERROR)).toBeVisible();
    expect(readHeadingsAndRows()).toEqual(before);
  });

  it("restores only the undone follow-up when two are marked done", async () => {
    const screen = await renderCard([buildTask(1, 0), buildTask(2, 0)]);
    await markDone(screen, "Follow-up 1");
    await expect
      .element(screen.getByText("Follow-up marked done"))
      .toBeVisible();
    await markDone(screen, "Follow-up 2");
    await expect
      .poll(
        () => screen.getByRole("button", { name: "Undo" }).elements().length,
      )
      .toBe(2);
    const [secondToast, firstToast] = [
      ...document.querySelectorAll("[data-sonner-toast]"),
    ];

    firstToast
      .querySelector<HTMLElement>('[aria-label="Close toast"]')!
      .click();
    await expect
      .poll(
        () => screen.getByRole("button", { name: "Undo" }).elements().length,
      )
      .toBe(1);
    expect(readHeadingsAndRows()).toEqual([]);
    [...secondToast.querySelectorAll("button")]
      .find(({ textContent }) => textContent === "Undo")!
      .click();

    await expect
      .poll(readHeadingsAndRows)
      .toEqual(["Today 1", "Follow-up 2 | Call with Marcus Webb | 2:00 PM"]);
  });

  it("shows No follow-ups yet and the add button when there are none", async () => {
    const screen = await renderCard([]);

    await expect.element(screen.getByText("No follow-ups yet")).toBeVisible();
    await screen.getByRole("button", { name: "Add follow-up" }).click();
    await expect
      .element(screen.getByRole("dialog", { name: "Create task" }))
      .toBeVisible();
  });

  it("offers a retry when the follow-ups cannot be loaded", async () => {
    let isOffline = true;
    const getList = async () => {
      if (isOffline) throw new Error("Synthetic failure");
      return { data: [buildTask(1, 0)], total: 1 } as never;
    };
    const screen = await renderCard([], { getList });
    await expect
      .element(screen.getByText("Follow-ups could not be loaded."))
      .toBeVisible();
    isOffline = false;

    await screen.getByRole("button", { name: "Retry" }).click();

    await expect.element(screen.getByText("Follow-up 1")).toBeVisible();
    expect(screen.getByRole("alert").query()).toBeNull();
  });

  it("colors only overdue headings and due labels orange", async () => {
    const screen = await renderCard([buildTask(1, -2), buildTask(2, 2)]);
    await expect.poll(readHeadingsAndRows).toHaveLength(4);
    const orange = resolveColor("--chip-orange-fg");

    expect(colorOf(screen, "Dec 28")).toBe(orange);
    expect(colorOf(screen, "Fri, Jan 1")).toBe(
      resolveColor("--foreground-soft"),
    );
    const [overdue, thisWeek] = document.querySelectorAll("h3");
    expect(getComputedStyle(overdue).color).toBe(orange);
    expect(getComputedStyle(thisWeek).color).toBe(
      resolveColor("--muted-foreground"),
    );
  });

  it("shows more of a long group on request", async () => {
    const screen = await renderCard(
      Array.from({ length: 7 }, (_, index) => buildTask(index + 1, 0)),
    );
    await expect.poll(readHeadingsAndRows).toHaveLength(6);
    expect(readHeadingsAndRows()[0]).toBe("Today 7");

    await screen.getByRole("button", { name: "Load more" }).click();

    await expect.poll(readHeadingsAndRows).toHaveLength(8);
  });
});
