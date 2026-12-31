import { addDays } from "date-fns";
import type { DataProvider } from "ra-core";
import type { ReactNode } from "react";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import { createDataProvider } from "@/components/atomic-crm/providers/fakerest";
import {
  buildCompany,
  buildContact,
  createCrmDb,
  StoryWrapper,
} from "@/test/StoryWrapper";
import { Sidebar } from "../layout/Sidebar";
import { Topbar } from "../layout/Topbar";
import type { ContactNote, Task } from "../types";
import { Dashboard } from "./Dashboard";

const practice = buildCompany({ id: 1, name: "Synthetic Practice" });
const avery = buildContact({
  id: 1,
  first_name: "Avery",
  last_name: "Test",
  company_id: practice.id,
  company_name: practice.name,
});
const note: ContactNote = {
  id: 1,
  contact_id: avery.id,
  text: "Synthetic note",
  date: "2025-01-02T10:00:00.000Z",
  sales_id: 0,
  status: "warm",
};
const buildTask = (id: number): Task => ({
  id,
  contact_id: avery.id,
  sales_id: 0,
  type: "call",
  text: `Follow-up ${id}`,
  due_date: addDays(new Date(), 30).toISOString(),
});

// Not the app's Layout: it would add a second toaster to StoryWrapper's own.
const Navigation = ({ children }: { children: ReactNode }) => (
  <div className="flex items-start">
    <Sidebar />
    <div className="min-w-0 flex-[999_1_560px]">
      <Topbar />
      {children}
    </div>
  </div>
);

const renderToday = async ({
  tasks,
  notes = [note],
}: {
  tasks: Task[];
  notes?: ContactNote[];
}) => {
  const server = createDataProvider({
    db: createCrmDb({
      companies: [practice],
      contacts: [avery],
      contact_notes: notes,
      tasks,
    }),
    silent: true,
  });
  const update = vi.fn<DataProvider["update"]>((resource, params) =>
    server.update(resource, params),
  );
  const deleteOne = vi.fn<DataProvider["delete"]>((resource, params) =>
    server.delete(resource, params),
  );
  let heldRead: Promise<void> | undefined;
  const getList = vi.fn<DataProvider["getList"]>(async (resource, params) => {
    const result = await server.getList(resource, params);
    if (resource === "tasks") await heldRead;
    return result as never;
  });
  const holdNextTaskRead = () => {
    let release = () => {};
    heldRead = new Promise((resolve) => {
      release = resolve;
    });
    return () => {
      heldRead = undefined;
      release();
    };
  };
  const taskReads = () =>
    getList.mock.calls.filter(([resource]) => resource === "tasks");
  await render(
    <StoryWrapper
      dataProvider={{ ...server, getList, update, delete: deleteOne } as never}
      layout={Navigation}
    >
      <Dashboard />
    </StoryWrapper>,
  );
  const taskUpdates = () =>
    update.mock.calls.filter(([resource]) => resource === "tasks");
  return { server, taskUpdates, taskReads, holdNextTaskRead, deleteOne };
};

const doneBox = (id: number) =>
  page.getByRole("checkbox", { name: `Mark done: Follow-up ${id}` });
const openSection = (name: string) =>
  page.getByRole("link", { name, exact: true }).click();
const closeToast = () =>
  page.getByRole("button", { name: "Close toast" }).click();
const undoButton = () => page.getByRole("button", { name: "Undo" });

describe("Follow-ups on Today", () => {
  beforeEach(async () => {
    await page.viewport(1440, 900);
  });

  it("reaches the card from a fresh workspace once the first note is added", async () => {
    await renderToday({ tasks: [buildTask(1)], notes: [] });
    await expect.element(page.getByText("2/3 done")).toBeVisible();

    await page.getByRole("link", { name: "Add note" }).click();
    await page.getByPlaceholder("Add a note").fill("Synthetic note");
    await page.getByRole("button", { name: "Save note" }).click();
    await expect.element(page.getByText("Note added")).toBeVisible();
    await openSection("Today");

    await expect.element(doneBox(1)).toBeVisible();
  });

  it("deletes only the selected follow-up", async () => {
    const { deleteOne } = await renderToday({
      tasks: [buildTask(1), buildTask(2)],
    });
    await expect.element(doneBox(1)).toBeVisible();

    await page
      .getByRole("button", { name: "Follow-up actions" })
      .first()
      .click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await expect.element(undoButton()).toBeVisible();
    await expect.element(doneBox(1)).not.toBeInTheDocument();
    await closeToast();

    await expect.poll(() => deleteOne.mock.calls.length).toBe(1);
    expect(deleteOne.mock.calls[0][0]).toBe("tasks");
    expect(deleteOne.mock.calls[0][1].id).toBe(1);
    await expect.element(doneBox(2)).toBeVisible();
  });

  it("keeps a follow-up pending across navigation and saves it once", async () => {
    const { taskUpdates } = await renderToday({
      tasks: [buildTask(1), buildTask(2)],
    });
    await doneBox(1).click();
    await expect.element(undoButton()).toBeVisible();

    await openSection("Contacts");
    await expect.element(page.getByText("Avery Test")).toBeVisible();
    await openSection("Today");

    await expect.element(doneBox(2)).toBeVisible();
    await expect.element(undoButton()).toBeVisible();
    expect(doneBox(1).query()).toBeNull();
    await closeToast();
    await expect.poll(() => taskUpdates().length).toBe(1);
    await expect.element(undoButton()).not.toBeInTheDocument();
    expect(doneBox(1).query()).toBeNull();
    expect(taskUpdates()).toHaveLength(1);
  });

  it("puts a follow-up back when Undo is pressed after navigation", async () => {
    const { taskUpdates } = await renderToday({ tasks: [buildTask(1)] });
    await doneBox(1).click();
    await expect.element(undoButton()).toBeVisible();
    await openSection("Contacts");
    await expect.element(page.getByText("Avery Test")).toBeVisible();
    await openSection("Today");
    await expect.element(page.getByText("No follow-ups yet")).toBeVisible();

    await undoButton().click();

    await expect.element(doneBox(1)).toBeVisible();
    expect(taskUpdates()).toHaveLength(0);
  });

  it("hides a pending follow-up on the contact page until Undo", async () => {
    const { taskUpdates } = await renderToday({
      tasks: [buildTask(1), buildTask(2)],
    });
    await expect.element(doneBox(1)).toBeVisible();
    await doneBox(1).click();
    await expect.element(undoButton()).toBeVisible();

    await page.getByRole("link", { name: "Avery Test" }).first().click();
    await expect
      .element(page.getByRole("heading", { name: "Avery Test", level: 1 }))
      .toBeVisible();

    await expect.element(doneBox(2)).toBeVisible();
    expect(doneBox(1).query()).toBeNull();
    await undoButton().click();
    await expect.element(doneBox(1)).toBeVisible();
    await expect.element(doneBox(1)).not.toBeChecked();
    await expect.element(doneBox(1)).toBeEnabled();
    expect(taskUpdates()).toHaveLength(0);
  });

  it("shows a follow-up reopened elsewhere after Refresh", async () => {
    const { server, taskUpdates } = await renderToday({
      tasks: [buildTask(1)],
    });
    await doneBox(1).click();
    await closeToast();
    await expect.poll(() => taskUpdates().length).toBe(1);
    await expect.element(page.getByText("No follow-ups yet")).toBeVisible();
    const { data: saved } = await server.getOne("tasks", { id: 1 });
    expect(saved.done_date).toBeTruthy();
    await server.update("tasks", {
      id: 1,
      data: { done_date: null },
      previousData: saved,
    });

    await page.getByRole("button", { name: "Refresh" }).click();

    await expect.element(doneBox(1)).toBeVisible();
  });

  it("ignores a list read that started before the save", async () => {
    const { taskUpdates, taskReads, holdNextTaskRead } = await renderToday({
      tasks: [buildTask(1), buildTask(2)],
    });
    await doneBox(1).click();
    const readsBefore = taskReads().length;
    const release = holdNextTaskRead();
    await page.getByRole("button", { name: "Refresh" }).click();
    await expect.poll(() => taskReads().length).toBe(readsBefore + 1);

    await closeToast();
    await expect.poll(() => taskUpdates().length).toBe(1);
    await expect.poll(() => taskReads().length).toBe(readsBefore + 2);
    release();

    await expect.element(doneBox(2)).toBeVisible();
    await expect.element(undoButton()).not.toBeInTheDocument();
    expect(doneBox(1).query()).toBeNull();
  });
});
