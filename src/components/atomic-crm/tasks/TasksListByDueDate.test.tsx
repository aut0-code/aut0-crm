import { addDays, format, set } from "date-fns";
import { RecordContextProvider } from "ra-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { buildContact, StoryWrapper } from "@/test/StoryWrapper";
import { ContactTasksList } from "../contacts/ContactTasksList";

const SATURDAY = new Date(2026, 11, 26, 10);
const WEEK = Array.from({ length: 7 }, (_, day) => addDays(SATURDAY, day));

const renderTaskDueIn = async (days: number, now: Date) => {
  vi.setSystemTime(now);
  await page.viewport(375, 667);
  const contact = buildContact({ first_name: "Avery", last_name: "Test" });
  const dueDate = set(addDays(now, days), { hours: 15, minutes: 30 });
  return render(
    <StoryWrapper
      data={{
        contacts: [contact],
        tasks: [
          {
            id: 1,
            contact_id: contact.id,
            sales_id: 0,
            type: "call",
            text: "Synthetic follow-up",
            due_date: dueDate.toISOString(),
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
});
