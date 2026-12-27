import { page } from "vitest/browser";
import { describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";
import {
  RecordContextProvider,
  useDataProvider,
  type DataProvider,
} from "ra-core";
import { StoryWrapper, buildContact } from "@/test/StoryWrapper";

import { AddTask } from "../tasks/AddTask";
import { Task } from "../tasks/Task";
import { TaskCreateSheet } from "../tasks/TaskCreateSheet";
import { defaultConfiguration, defaultTaskTypes } from "./defaultConfiguration";
import { useConfigurationLoader } from "./useConfigurationLoader";

const ConfigurationLoader = () => {
  useConfigurationLoader();
  return null;
};

describe("defaultTaskTypes and practice-contact follow-up", () => {
  it("retains every existing task type and adds Verify practice contact once", () => {
    expect(defaultTaskTypes).toEqual([
      { value: "none", label: "None" },
      { value: "email", label: "Email" },
      { value: "demo", label: "Demo" },
      { value: "lunch", label: "Lunch" },
      { value: "meeting", label: "Meeting" },
      { value: "follow-up", label: "Follow-up" },
      { value: "thank-you", label: "Thank you" },
      { value: "ship", label: "Ship" },
      { value: "call", label: "Call" },
      { value: "verify-practice-contact", label: "Verify practice contact" },
    ]);
  });

  it("saves and displays Verify practice contact on desktop (1280px)", async () => {
    await page.viewport(1280, 800);
    let dataProvider: DataProvider | null = null;
    const DataProviderListener = () => {
      dataProvider = useDataProvider();
      return null;
    };

    const avery = buildContact({
      id: 42,
      first_name: "Avery",
      last_name: "Test",
    });

    const screen = await render(
      <StoryWrapper
        data={{
          contacts: [avery],
          tasks: [],
        }}
      >
        <ConfigurationLoader />
        <DataProviderListener />
        <RecordContextProvider value={avery}>
          <AddTask />
        </RecordContextProvider>
      </StoryWrapper>,
    );

    await screen.getByRole("button", { name: /add task/i }).click();

    await screen.getByLabelText(/description/i).fill("Confirm office line");
    const dueDateInput = "2027-04-12T15:30";
    const expectedDueDate = new Date(dueDateInput).toISOString();
    await screen.getByLabelText(/due date/i).fill(dueDateInput);

    await screen.getByRole("combobox", { name: /type/i }).click();
    const options = screen.getByRole("listbox");
    await expect
      .element(options.getByRole("option", { name: "Call" }))
      .toBeVisible();
    expect(
      options.getByRole("option", { name: "Verify practice contact" }).all(),
    ).toHaveLength(1);
    await options
      .getByRole("option", { name: "Verify practice contact" })
      .click();

    await screen.getByRole("button", { name: /^save$/i }).click();

    await expect
      .poll(async () => {
        const { data } = await dataProvider!.getList("tasks", {
          filter: { contact_id: avery.id },
          pagination: { page: 1, perPage: 10 },
          sort: { field: "id", order: "ASC" },
        });
        return data.length;
      })
      .toBe(1);

    const { data: tasks } = await dataProvider!.getList("tasks", {
      filter: { contact_id: avery.id },
      pagination: { page: 1, perPage: 10 },
      sort: { field: "id", order: "ASC" },
    });
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({
      contact_id: avery.id,
      text: "Confirm office line",
      type: "verify-practice-contact",
    });
    expect(new Date(tasks[0].due_date).toISOString()).toBe(expectedDueDate);

    const taskRow = await render(
      <StoryWrapper
        data={{
          contacts: [avery],
          tasks,
        }}
      >
        <Task task={tasks[0]} />
      </StoryWrapper>,
    );

    await expect
      .element(taskRow.getByText("Verify practice contact", { exact: true }))
      .toBeVisible();
    await expect
      .element(taskRow.getByText(/Confirm office line/))
      .toBeVisible();
  });

  it("offers Verify practice contact and Call on mobile (390px) and saves the stable value", async () => {
    await page.viewport(390, 844);
    let dataProvider: DataProvider | null = null;
    const DataProviderListener = () => {
      dataProvider = useDataProvider();
      return null;
    };

    const avery = buildContact({
      id: 43,
      first_name: "Avery",
      last_name: "Test",
    });

    const screen = await render(
      <StoryWrapper
        data={{
          contacts: [avery],
          tasks: [],
        }}
      >
        <ConfigurationLoader />
        <DataProviderListener />
        <TaskCreateSheet open onOpenChange={() => {}} contact_id={avery.id} />
      </StoryWrapper>,
    );

    await screen.getByLabelText(/description/i).fill("Confirm office line");
    const dueDateInput = "2027-04-12T15:30";
    const expectedDueDate = new Date(dueDateInput).toISOString();
    const dueField = screen.getByLabelText(/due date/i);
    await dueField.clear();
    await dueField.fill(dueDateInput);

    await screen.getByRole("combobox", { name: /type/i }).click();
    const options = screen.getByRole("listbox");
    await expect
      .element(options.getByRole("option", { name: "Call" }))
      .toBeVisible();
    expect(
      options.getByRole("option", { name: "Verify practice contact" }).all(),
    ).toHaveLength(1);
    await options
      .getByRole("option", { name: "Verify practice contact" })
      .click();

    await screen.getByRole("button", { name: /^save$/i }).click();

    await expect
      .poll(async () => {
        const { data } = await dataProvider!.getList("tasks", {
          filter: { contact_id: avery.id },
          pagination: { page: 1, perPage: 10 },
          sort: { field: "id", order: "ASC" },
        });
        return data.length;
      })
      .toBe(1);

    const { data: tasks } = await dataProvider!.getList("tasks", {
      filter: { contact_id: avery.id },
      pagination: { page: 1, perPage: 10 },
      sort: { field: "id", order: "ASC" },
    });
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({
      contact_id: avery.id,
      text: "Confirm office line",
      type: "verify-practice-contact",
    });
    expect(new Date(tasks[0].due_date).toISOString()).toBe(expectedDueDate);

    const taskRow = await render(
      <StoryWrapper
        data={{
          contacts: [avery],
          tasks,
        }}
      >
        <Task task={tasks[0]} />
      </StoryWrapper>,
    );

    await expect
      .element(taskRow.getByText("Verify practice contact", { exact: true }))
      .toBeVisible();
    await expect
      .element(taskRow.getByText(/Confirm office line/))
      .toBeVisible();
  });

  it("does not overwrite persisted workspace taskTypes", async () => {
    await page.viewport(1280, 800);
    const avery = buildContact({
      id: 44,
      first_name: "Avery",
      last_name: "Test",
    });
    const customTaskTypes = [
      { value: "call", label: "Call" },
      { value: "custom-check", label: "Custom check" },
    ];

    const screen = await render(
      <StoryWrapper
        data={{
          configuration: [
            {
              id: 1,
              config: { ...defaultConfiguration, taskTypes: customTaskTypes },
            },
          ],
          contacts: [avery],
          tasks: [],
        }}
      >
        <ConfigurationLoader />
        <RecordContextProvider value={avery}>
          <AddTask />
        </RecordContextProvider>
      </StoryWrapper>,
    );

    await screen.getByRole("button", { name: /add task/i }).click();
    await screen.getByRole("combobox", { name: /type/i }).click();

    const options = screen.getByRole("listbox");
    await expect
      .element(options.getByRole("option", { name: "Custom check" }))
      .toBeVisible();
    await expect
      .element(options.getByRole("option", { name: "Call" }))
      .toBeVisible();
    expect(
      options.getByRole("option", { name: "Verify practice contact" }).all(),
    ).toHaveLength(0);
  });
});
