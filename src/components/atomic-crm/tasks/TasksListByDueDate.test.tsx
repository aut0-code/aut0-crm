import { addDays, format, set, subDays, subMinutes } from "date-fns";
import { RecordContextProvider } from "ra-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { buildContact, buildSale, StoryWrapper } from "@/test/StoryWrapper";
import { ContactTasksList } from "../contacts/ContactTasksList";
import type { Task } from "../types";

const SATURDAY = new Date(2026, 11, 26, 10);
const WEEK = Array.from({ length: 7 }, (_, day) => addDays(SATURDAY, day));

const renderTaskDueIn = async (
  days: number,
  now: Date,
  overrides: Partial<Task> = {},
) => {
  vi.setSystemTime(now);
  await page.viewport(375, 667);
  const contact = buildContact({ first_name: "Avery", last_name: "Test" });
  const dueDate = set(addDays(now, days), { hours: 15, minutes: 30 });
  return render(
    <StoryWrapper
      data={{
        contacts: [contact],
        sales: [
          buildSale({ id: 0, first_name: "Riley", last_name: "Chen" }),
          buildSale({ id: 2, first_name: "Jordan", last_name: "Reyes" }),
        ],
        tasks: [
          {
            id: 1,
            contact_id: contact.id,
            sales_id: 0,
            type: "call",
            text: "Synthetic follow-up",
            due_date: dueDate.toISOString(),
            ...overrides,
          },
        ],
      }}
    >
      <RecordContextProvider value={contact}>
        <ContactTasksList />
      </RecordContextProvider>
    </StoryWrapper>,
  );
};

const buildTask = (id: number, daysAgo: number): Task => ({
  id,
  contact_id: 1,
  sales_id: 0,
  type: "call",
  text: `Follow-up ${id}`,
  due_date: subDays(new Date(), daysAgo).toISOString(),
});

const renderTasks = async (tasks: Task[]) => {
  await page.viewport(375, 667);
  const contact = buildContact({ id: 1 });
  return render(
    <StoryWrapper data={{ contacts: [contact], tasks }}>
      <RecordContextProvider value={contact}>
        <ContactTasksList />
      </RecordContextProvider>
    </StoryWrapper>,
  );
};

describe("TasksListByDueDate", () => {
  afterEach(async () => {
    vi.useRealTimers();
    await page.viewport(1280, 800);
  });

  it.each(WEEK.map((now) => ({ weekday: format(now, "EEEE"), now })))(
    "lists a task due tomorrow once, under Tomorrow, on a $weekday",
    async ({ now }) => {
      const screen = await renderTaskDueIn(1, now);

      await expect.element(screen.getByText("Tomorrow")).toBeVisible();
      expect(screen.getByRole("checkbox").all()).toHaveLength(1);
      expect(screen.getByText("Later").query()).toBeNull();
      expect(screen.getByText("This week").query()).toBeNull();
    },
  );

  it("lists a task due in two days once, under Later, on a Saturday", async () => {
    const screen = await renderTaskDueIn(2, SATURDAY);

    await expect.element(screen.getByText("Later")).toBeVisible();
    expect(screen.getByRole("checkbox").all()).toHaveLength(1);
    expect(screen.getByText("Tomorrow").query()).toBeNull();
  });

  it("names the one person a task is assigned to", async () => {
    const screen = await renderTaskDueIn(1, SATURDAY, { sales_id: 2 });

    await expect
      .element(screen.getByText("Assigned to Jordan Reyes"))
      .toBeVisible();
    expect(screen.getByText(/Assigned to/).all()).toHaveLength(1);
  });

  it("lists a task completed a minute ago under Completed, not Overdue", async () => {
    const screen = await renderTaskDueIn(-3, SATURDAY, {
      done_date: subMinutes(SATURDAY, 1).toISOString(),
    });

    await expect.element(screen.getByText("Completed")).toBeVisible();
    expect(screen.getByText("Overdue").query()).toBeNull();
    await expect.element(screen.getByRole("checkbox")).toBeChecked();
  });

  it("offers no way to reopen, reschedule or edit a completed task", async () => {
    const screen = await renderTaskDueIn(-3, SATURDAY, {
      done_date: subMinutes(SATURDAY, 1).toISOString(),
    });

    await expect
      .element(screen.getByRole("checkbox"))
      .toHaveAttribute("aria-disabled", "true");
    await screen.getByRole("button", { name: "task actions" }).click();
    await expect
      .element(screen.getByRole("menuitem", { name: "Delete" }))
      .toBeVisible();
    expect(screen.getByRole("menuitem").all()).toHaveLength(1);
  });

  it("lists an open task that comes after more than 1,000 completed ones", async () => {
    const completed = Array.from({ length: 1001 }, (_, index) => ({
      ...buildTask(index + 1, 30),
      done_date: subDays(new Date(), 20).toISOString(),
    }));

    const screen = await renderTasks([...completed, buildTask(1002, 2)]);

    await expect.element(screen.getByText("Overdue")).toBeVisible();
    await expect.element(screen.getByText(/Follow-up 1002/)).toBeVisible();
    expect(screen.getByRole("checkbox").all()).toHaveLength(1);
  });

  it("lists every one of more than 1,000 open tasks, the earliest due first", async () => {
    const overdue = Array.from({ length: 1000 }, (_, index) =>
      buildTask(index + 1, 2),
    );

    const screen = await renderTasks([
      ...overdue,
      buildTask(1001, -1),
      buildTask(1002, 30),
    ]);

    await expect.element(screen.getByText("Tomorrow")).toBeVisible();
    await expect.element(screen.getByText(/Follow-up 1001/)).toBeVisible();
    await expect
      .element(screen.getByText(/Follow-up \d+/).first())
      .toMatchTextContent("Follow-up 1002");
  });

  it("moves an overdue task to Completed when checked, and back with Undo", async () => {
    const screen = await renderTaskDueIn(-3, SATURDAY);
    await expect.element(screen.getByText("Overdue")).toBeVisible();

    await screen.getByRole("checkbox").click();

    await expect.element(screen.getByText("Completed")).toBeVisible();
    await expect.element(screen.getByText("Overdue")).not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Undo" }).click();
    await expect.element(screen.getByText("Overdue")).toBeVisible();
    await expect.element(screen.getByRole("checkbox")).not.toBeChecked();
  });
});
