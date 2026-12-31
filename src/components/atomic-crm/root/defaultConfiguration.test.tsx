import { useLayoutEffect, useRef, useState } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { page, type Locator } from "vitest/browser";
import { describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import {
  RecordContextProvider,
  useDataProvider,
  useStoreContext,
  type DataProvider,
  type Store,
} from "ra-core";
import { StoryWrapper, buildContact, createCrmDb } from "@/test/StoryWrapper";

import { createDataProvider } from "../providers/fakerest";
import { SettingsPage } from "../settings/SettingsPage";
import { AddTask } from "../tasks/AddTask";
import { Task } from "../tasks/Task";
import { TaskCreateSheet } from "../tasks/TaskCreateSheet";
import {
  CONFIGURATION_STORE_KEY,
  type ConfigurationContextValue,
} from "./ConfigurationContext";
import { defaultConfiguration, defaultTaskTypes } from "./defaultConfiguration";
import {
  resolveConfiguration,
  useConfigurationLoader,
} from "./useConfigurationLoader";

const LEGACY_DEFAULT_TASK_TYPES_6F93470B = [
  { value: "none", label: "None" },
  { value: "email", label: "Email" },
  { value: "demo", label: "Demo" },
  { value: "lunch", label: "Lunch" },
  { value: "meeting", label: "Meeting" },
  { value: "follow-up", label: "Follow-up" },
  { value: "thank-you", label: "Thank you" },
  { value: "ship", label: "Ship" },
  { value: "call", label: "Call" },
];

const ConfigurationLoader = () => {
  useConfigurationLoader();
  return null;
};

const deferConfigurationGetOne = (baseDataProvider: DataProvider) => {
  let resolveGetOne!: (value: { data: any }) => void;
  const deferredGetOne = new Promise<{ data: any }>((resolve) => {
    resolveGetOne = resolve;
  });
  const getOne = ((resource, params) =>
    resource === "configuration"
      ? deferredGetOne
      : baseDataProvider.getOne(resource, params)) as DataProvider["getOne"];

  return {
    getOne,
    resolve: async () => {
      resolveGetOne(await baseDataProvider.getOne("configuration", { id: 1 }));
    },
  };
};

const DeferredConfigurationLoader = ({
  seedQueryData,
}: {
  seedQueryData: (client: QueryClient) => void;
}) => {
  const queryClient = useQueryClient();
  const [ready, setReady] = useState(false);
  const seededRef = useRef(false);

  useLayoutEffect(() => {
    if (seededRef.current) return;
    seededRef.current = true;
    seedQueryData(queryClient);
    setReady(true);
  }, [queryClient, seedQueryData]);

  return ready ? <ConfigurationLoader /> : null;
};

const SeedConfigurationStore = ({
  config,
}: {
  config: Partial<ConfigurationContextValue>;
}) => {
  const store = useStoreContext();
  const seededRef = useRef(false);
  useLayoutEffect(() => {
    if (seededRef.current) return;
    seededRef.current = true;
    store.setItem(CONFIGURATION_STORE_KEY, config);
  }, [store, config]);
  return null;
};

const renderReopenableSettings = async (
  initialTaskTypes: ConfigurationContextValue["taskTypes"],
) => {
  await page.viewport(1280, 800);
  const baseDataProvider = createDataProvider({
    db: createCrmDb({
      configuration: [
        {
          id: 1,
          config: {
            ...defaultConfiguration,
            taskTypes: initialTaskTypes,
          },
        },
      ],
    }),
    latency: 0,
    silent: true,
  });
  const updateSpy = vi.spyOn(baseDataProvider, "update");
  const storeRef: { current: Store | null } = { current: null };
  const clientRef: { current: QueryClient | null } = { current: null };
  let getOneCalls = 0;
  let resolveSecondGetOne!: (value: { data: any }) => void;
  const secondGetOnePromise = new Promise<{ data: any }>((resolve) => {
    resolveSecondGetOne = resolve;
  });

  const Harness = () => {
    const [showSettings, setShowSettings] = useState(true);
    storeRef.current = useStoreContext();
    clientRef.current = useQueryClient();
    return (
      <>
        <button type="button" onClick={() => setShowSettings((open) => !open)}>
          Toggle Settings
        </button>
        <ConfigurationLoader />
        {showSettings ? <SettingsPage /> : null}
      </>
    );
  };

  const screen = await render(
    <StoryWrapper
      dataProvider={{
        ...baseDataProvider,
        getOne: ((resource, params) => {
          if (resource === "configuration") {
            getOneCalls += 1;
            if (getOneCalls === 2) {
              return secondGetOnePromise;
            }
          }
          return baseDataProvider.getOne(resource, params);
        }) as DataProvider["getOne"],
      }}
    >
      <Harness />
    </StoryWrapper>,
  );

  const readTaskTypeInputs = () =>
    Array.from(document.querySelectorAll<HTMLInputElement>("#tasks input")).map(
      (input) => input.value,
    );

  const updateServerTaskTypes = async (
    taskTypes: ConfigurationContextValue["taskTypes"],
  ) => {
    const { data: prevRow } = await baseDataProvider.getOne("configuration", {
      id: 1,
    });
    await baseDataProvider.update("configuration", {
      id: 1,
      data: {
        config: {
          ...defaultConfiguration,
          taskTypes,
        },
      },
      previousData: prevRow,
    });
    updateSpy.mockClear();
  };

  return {
    baseDataProvider,
    clientRef,
    getGetOneCalls: () => getOneCalls,
    readTaskTypeInputs,
    resolveSecondGetOne: async () => {
      resolveSecondGetOne(
        await baseDataProvider.getOne("configuration", { id: 1 }),
      );
    },
    screen,
    storeRef,
    updateServerTaskTypes,
    updateSpy,
  };
};

// A DOM click, because the browser sometimes never confirms the pointer click on this long page,
// although the settings are saved.
const pressSave = async (button: Locator) => {
  await expect.element(button).toBeEnabled();
  (button.element() as HTMLButtonElement).click();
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

    await pressSave(screen.getByRole("button", { name: /^save$/i }));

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

    await pressSave(screen.getByRole("button", { name: /^save$/i }));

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

  it("refreshes the cached nine legacy defaults when the server configuration is empty", async () => {
    await page.viewport(1280, 800);
    const avery = buildContact({
      id: 45,
      first_name: "Avery",
      last_name: "Test",
    });
    const savedTask = {
      id: 901,
      contact_id: avery.id,
      type: "verify-practice-contact",
      text: "Confirm office line",
      due_date: "2027-04-12T15:30:00.000Z",
    };

    const screen = await render(
      <StoryWrapper
        data={{
          contacts: [avery],
          tasks: [savedTask],
        }}
      >
        <SeedConfigurationStore
          config={{
            ...defaultConfiguration,
            taskTypes: LEGACY_DEFAULT_TASK_TYPES_6F93470B,
          }}
        />
        <ConfigurationLoader />
        <RecordContextProvider value={avery}>
          <AddTask />
        </RecordContextProvider>
        <Task task={savedTask} />
      </StoryWrapper>,
    );

    await expect
      .element(screen.getByText("Verify practice contact", { exact: true }))
      .toBeVisible();
    expect(
      screen.getByText("verify-practice-contact", { exact: true }).all(),
    ).toHaveLength(0);

    await screen.getByRole("button", { name: /add task/i }).click();
    await screen.getByRole("combobox", { name: /type/i }).click();

    const options = screen.getByRole("listbox");
    await expect
      .poll(
        () =>
          options.getByRole("option", { name: "Verify practice contact" }).all()
            .length,
      )
      .toBe(1);
    expect(options.getByRole("option", { name: "Call" }).all()).toHaveLength(1);
  });

  it("does not write configuration to the server when refreshing legacy defaults on load", async () => {
    await page.viewport(1280, 800);
    const avery = buildContact({
      id: 46,
      first_name: "Avery",
      last_name: "Test",
    });
    const baseDataProvider = createDataProvider({
      db: createCrmDb({
        contacts: [avery],
        tasks: [],
      }),
      silent: true,
    });
    const updateSpy = vi.spyOn(baseDataProvider, "update");
    const updateConfigurationSpy = vi.spyOn(
      baseDataProvider,
      "updateConfiguration",
    );

    const screen = await render(
      <StoryWrapper dataProvider={baseDataProvider}>
        <SeedConfigurationStore
          config={{
            ...defaultConfiguration,
            taskTypes: LEGACY_DEFAULT_TASK_TYPES_6F93470B,
          }}
        />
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
      .poll(
        () =>
          options.getByRole("option", { name: "Verify practice contact" }).all()
            .length,
      )
      .toBe(1);

    expect(updateConfigurationSpy).not.toHaveBeenCalled();
    expect(
      updateSpy.mock.calls.filter(([resource]) => resource === "configuration"),
    ).toHaveLength(0);

    const { data: persisted } = await baseDataProvider.getOne("configuration", {
      id: 1,
    });
    expect(persisted.config).toEqual({});
  });

  it("publishes refreshed task types instead of stale defaults on an unrelated settings save", async () => {
    await page.viewport(1280, 800);
    const baseDataProvider = createDataProvider({
      db: createCrmDb(),
      latency: 0,
      silent: true,
    });
    const updateSpy = vi.spyOn(baseDataProvider, "update");
    const getListSpy = vi.spyOn(baseDataProvider, "getList");
    let resolveServerConfig!: (config: ConfigurationContextValue) => void;
    const serverConfigPromise = new Promise<ConfigurationContextValue>(
      (resolve) => {
        resolveServerConfig = resolve;
      },
    );
    const { getOne: deferredGetOne, resolve: resolveGetOne } =
      deferConfigurationGetOne(baseDataProvider);

    const screen = await render(
      <StoryWrapper
        dataProvider={{
          ...baseDataProvider,
          getOne: deferredGetOne,
          getConfiguration: () => serverConfigPromise,
        }}
      >
        <SeedConfigurationStore
          config={{
            ...defaultConfiguration,
            taskTypes: LEGACY_DEFAULT_TASK_TYPES_6F93470B,
          }}
        />
        <ConfigurationLoader />
        <SettingsPage />
      </StoryWrapper>,
    );

    await expect
      .poll(() =>
        getListSpy.mock.calls.some(([resource]) => resource === "deals"),
      )
      .toBe(true);

    const readTaskTypeInputs = () =>
      Array.from(
        document.querySelectorAll<HTMLInputElement>("#tasks input"),
      ).map((input) => input.value);

    await expect.poll(() => readTaskTypeInputs()).toHaveLength(9);
    expect(readTaskTypeInputs()).not.toContain("Verify practice contact");

    resolveServerConfig({} as ConfigurationContextValue);
    await resolveGetOne();

    await expect
      .poll(() => readTaskTypeInputs())
      .toContain("Verify practice contact");

    const titleInput = screen.getByLabelText(/app title/i);
    await titleInput.fill("aut0 CRM");
    const saveButton = screen.getByRole("button", { name: /^save$/i });
    await expect.element(saveButton).toBeEnabled();
    await pressSave(saveButton);

    await expect
      .poll(async () => {
        const { data } = await baseDataProvider.getOne("configuration", {
          id: 1,
        });
        return data.config?.title;
      })
      .toBe("aut0 CRM");

    const configUpdateCalls = updateSpy.mock.calls.filter(
      ([resource]) => resource === "configuration",
    );
    expect(configUpdateCalls).toHaveLength(1);
    expect(configUpdateCalls[0][1].data.config.taskTypes).toEqual(
      defaultTaskTypes,
    );

    const { data: persisted } = await baseDataProvider.getOne("configuration", {
      id: 1,
    });
    expect(persisted.config.title).toBe("aut0 CRM");
    expect(persisted.config.taskTypes).toEqual(defaultTaskTypes);
    expect(
      persisted.config.taskTypes.filter(
        (taskType: { value: string }) =>
          taskType.value === "verify-practice-contact",
      ),
    ).toHaveLength(1);
  });

  it("preserves cached task types without rewriting when server configuration fails to load", async () => {
    await page.viewport(1280, 800);
    const avery = buildContact({
      id: 47,
      first_name: "Avery",
      last_name: "Test",
    });
    const seededConfig: ConfigurationContextValue = {
      ...defaultConfiguration,
      title: "Cached Workspace",
      taskTypes: LEGACY_DEFAULT_TASK_TYPES_6F93470B,
    };
    let getConfigCalls = 0;
    const storeRef: { current: Store | null } = { current: null };
    const StoreListener = () => {
      storeRef.current = useStoreContext();
      return null;
    };

    const screen = await render(
      <StoryWrapper
        data={{
          contacts: [avery],
          tasks: [],
        }}
        dataProvider={{
          getConfiguration: async () => {
            getConfigCalls += 1;
            throw new Error("Network unavailable");
          },
        }}
      >
        <SeedConfigurationStore config={seededConfig} />
        <StoreListener />
        <ConfigurationLoader />
        <RecordContextProvider value={avery}>
          <AddTask />
        </RecordContextProvider>
      </StoryWrapper>,
    );

    await expect.poll(() => getConfigCalls).toBe(1);

    await screen.getByRole("button", { name: /add task/i }).click();
    await screen.getByRole("combobox", { name: /type/i }).click();

    const options = screen.getByRole("listbox");
    await expect
      .element(options.getByRole("option", { name: "Call" }))
      .toBeVisible();
    expect(
      options.getByRole("option", { name: "Verify practice contact" }).all(),
    ).toHaveLength(0);
    expect(storeRef.current?.getItem(CONFIGURATION_STORE_KEY)).toEqual(
      seededConfig,
    );
  });

  it.each(["pending", "reject"] as const)(
    "publishes refreshed task types on an unrelated settings save while the loader %s",
    async (mode) => {
      await page.viewport(1280, 800);
      const baseDataProvider = createDataProvider({
        db: createCrmDb(),
        latency: 0,
        silent: true,
      });
      const updateSpy = vi.spyOn(baseDataProvider, "update");
      const getOneSpy = vi.spyOn(baseDataProvider, "getOne");
      const getListSpy = vi.spyOn(baseDataProvider, "getList");
      const pendingConfigPromise = new Promise<ConfigurationContextValue>(
        () => {},
      );
      let getConfigCalls = 0;

      const screen = await render(
        <StoryWrapper
          dataProvider={{
            ...baseDataProvider,
            getConfiguration: () => {
              getConfigCalls += 1;
              return mode === "pending"
                ? pendingConfigPromise
                : Promise.reject(new Error("Network unavailable"));
            },
          }}
        >
          <SeedConfigurationStore
            config={{
              ...defaultConfiguration,
              taskTypes: LEGACY_DEFAULT_TASK_TYPES_6F93470B,
            }}
          />
          <ConfigurationLoader />
          <SettingsPage />
        </StoryWrapper>,
      );

      await expect
        .poll(() =>
          getOneSpy.mock.calls.some(
            ([resource]) => resource === "configuration",
          ),
        )
        .toBe(true);
      await expect
        .poll(() =>
          getListSpy.mock.calls.some(([resource]) => resource === "deals"),
        )
        .toBe(true);
      if (mode === "reject") {
        await expect.poll(() => getConfigCalls).toBe(1);
      }

      const readTaskTypeInputs = () =>
        Array.from(
          document.querySelectorAll<HTMLInputElement>("#tasks input"),
        ).map((input) => input.value);
      await expect
        .poll(() => readTaskTypeInputs())
        .toContain("Verify practice contact");

      const titleInput = screen.getByLabelText(/app title/i);
      await titleInput.fill("aut0 CRM");
      await pressSave(screen.getByRole("button", { name: /^save$/i }));

      await expect
        .poll(async () => {
          const { data } = await baseDataProvider.getOne("configuration", {
            id: 1,
          });
          return data.config?.title;
        })
        .toBe("aut0 CRM");

      const configUpdateCalls = updateSpy.mock.calls.filter(
        ([resource]) => resource === "configuration",
      );
      expect(configUpdateCalls).toHaveLength(1);
      expect(configUpdateCalls[0][1].data.config.taskTypes).toEqual(
        defaultTaskTypes,
      );

      const { data: persisted } = await baseDataProvider.getOne(
        "configuration",
        { id: 1 },
      );
      expect(persisted.config.title).toBe("aut0 CRM");
      expect(persisted.config.taskTypes).toEqual(defaultTaskTypes);
    },
  );

  it("prevents stale settings submission while Settings own read is pending and preserves explicit server legacy task types", async () => {
    await page.viewport(1280, 800);
    const baseDataProvider = createDataProvider({
      db: createCrmDb({
        configuration: [
          {
            id: 1,
            config: {
              ...defaultConfiguration,
              taskTypes: LEGACY_DEFAULT_TASK_TYPES_6F93470B,
            },
          },
        ],
      }),
      latency: 0,
      silent: true,
    });
    const updateSpy = vi.spyOn(baseDataProvider, "update");
    const getListSpy = vi.spyOn(baseDataProvider, "getList");
    const { getOne: deferredGetOne, resolve: resolveGetOne } =
      deferConfigurationGetOne(baseDataProvider);

    const screen = await render(
      <StoryWrapper
        dataProvider={{
          ...baseDataProvider,
          getOne: deferredGetOne,
          getConfiguration: () => new Promise(() => {}),
        }}
      >
        <SeedConfigurationStore
          config={{
            ...defaultConfiguration,
            taskTypes: LEGACY_DEFAULT_TASK_TYPES_6F93470B,
          }}
        />
        <ConfigurationLoader />
        <SettingsPage />
      </StoryWrapper>,
    );

    await expect
      .poll(() =>
        getListSpy.mock.calls.some(([resource]) => resource === "deals"),
      )
      .toBe(true);

    const saveButton = screen.getByRole("button", { name: /^save$/i });
    await expect.element(saveButton).toBeDisabled();

    await resolveGetOne();
    await expect.element(saveButton).toBeEnabled();

    await screen.getByLabelText(/app title/i).fill("aut0 CRM");
    await pressSave(saveButton);

    await expect
      .poll(async () => {
        const { data } = await baseDataProvider.getOne("configuration", {
          id: 1,
        });
        return data.config?.title;
      })
      .toBe("aut0 CRM");

    const readConfigUpdates = () =>
      updateSpy.mock.calls.filter(([resource]) => resource === "configuration");
    await expect.poll(readConfigUpdates).toHaveLength(1);
    expect(readConfigUpdates()[0][1].data.config.taskTypes).toEqual(
      LEGACY_DEFAULT_TASK_TYPES_6F93470B,
    );
  });

  it("preserves an in-progress title edit when task types refresh before saving", async () => {
    await page.viewport(1280, 800);
    const baseDataProvider = createDataProvider({
      db: createCrmDb(),
      latency: 0,
      silent: true,
    });
    const updateSpy = vi.spyOn(baseDataProvider, "update");
    const getListSpy = vi.spyOn(baseDataProvider, "getList");
    let resolveServerConfig!: (config: ConfigurationContextValue) => void;
    const serverConfigPromise = new Promise<ConfigurationContextValue>(
      (resolve) => {
        resolveServerConfig = resolve;
      },
    );
    const { getOne: deferredGetOne, resolve: resolveGetOne } =
      deferConfigurationGetOne(baseDataProvider);

    const screen = await render(
      <StoryWrapper
        dataProvider={{
          ...baseDataProvider,
          getOne: deferredGetOne,
          getConfiguration: () => serverConfigPromise,
        }}
      >
        <SeedConfigurationStore
          config={{
            ...defaultConfiguration,
            taskTypes: LEGACY_DEFAULT_TASK_TYPES_6F93470B,
          }}
        />
        <ConfigurationLoader />
        <SettingsPage />
      </StoryWrapper>,
    );

    await expect
      .poll(() =>
        getListSpy.mock.calls.some(([resource]) => resource === "deals"),
      )
      .toBe(true);

    const readTaskTypeInputs = () =>
      Array.from(
        document.querySelectorAll<HTMLInputElement>("#tasks input"),
      ).map((input) => input.value);

    await expect.poll(() => readTaskTypeInputs()).toHaveLength(9);

    const titleInput = screen.getByLabelText(/app title/i);
    await titleInput.fill("aut0 CRM");

    resolveServerConfig({} as ConfigurationContextValue);

    await expect
      .poll(() => readTaskTypeInputs())
      .toContain("Verify practice contact");
    await expect.element(titleInput).toHaveValue("aut0 CRM");

    await resolveGetOne();
    const saveButton = screen.getByRole("button", { name: /^save$/i });
    await expect.element(saveButton).toBeEnabled();
    await expect.element(titleInput).toHaveValue("aut0 CRM");

    await pressSave(saveButton);

    await expect
      .poll(
        () =>
          updateSpy.mock.calls.filter(
            ([resource]) => resource === "configuration",
          ).length,
      )
      .toBe(1);

    const configUpdateCalls = updateSpy.mock.calls.filter(
      ([resource]) => resource === "configuration",
    );
    expect(configUpdateCalls[0][1].data.config.title).toBe("aut0 CRM");
    expect(configUpdateCalls[0][1].data.config.taskTypes).toEqual(
      defaultTaskTypes,
    );

    const { data: persisted } = await baseDataProvider.getOne("configuration", {
      id: 1,
    });
    expect(persisted.config.title).toBe("aut0 CRM");
    expect(persisted.config.taskTypes).toEqual(defaultTaskTypes);

    await screen.getByRole("button", { name: /reset to defaults/i }).click();
    await expect.element(titleInput).toHaveValue(defaultConfiguration.title);
  });

  it("guards reopened Settings submission while configuration refetch is in flight and saves the refreshed ten choices", async () => {
    const {
      baseDataProvider,
      clientRef,
      getGetOneCalls,
      readTaskTypeInputs,
      resolveSecondGetOne,
      screen,
      storeRef,
      updateServerTaskTypes,
      updateSpy,
    } = await renderReopenableSettings(LEGACY_DEFAULT_TASK_TYPES_6F93470B);

    await expect.poll(getGetOneCalls).toBe(1);
    await expect
      .element(screen.getByRole("button", { name: /^save$/i }))
      .toBeEnabled();
    await expect.poll(readTaskTypeInputs).toHaveLength(9);

    await screen.getByRole("button", { name: "Toggle Settings" }).click();
    await expect.poll(() => document.querySelector("#tasks")).toBeNull();

    await updateServerTaskTypes(defaultTaskTypes);
    await clientRef.current!.refetchQueries({
      queryKey: ["configuration"],
      exact: true,
    });
    await expect
      .poll(
        () =>
          storeRef.current?.getItem<ConfigurationContextValue>(
            CONFIGURATION_STORE_KEY,
          )?.taskTypes,
      )
      .toEqual(defaultTaskTypes);

    await screen.getByRole("button", { name: "Toggle Settings" }).click();
    await expect.poll(getGetOneCalls).toBe(2);

    const saveButton = screen.getByRole("button", { name: /^save$/i });
    await expect.element(saveButton).toBeDisabled();
    await expect.poll(readTaskTypeInputs).toHaveLength(10);

    const titleInput = screen.getByLabelText(/app title/i);
    await titleInput.fill("Reopened");

    const formElement = document.querySelector("form");
    expect(formElement).not.toBeNull();
    formElement!.requestSubmit();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(
      updateSpy.mock.calls.filter(([resource]) => resource === "configuration"),
    ).toHaveLength(0);

    await resolveSecondGetOne();
    await expect.element(saveButton).toBeEnabled();
    await expect.element(titleInput).toHaveValue("Reopened");

    await pressSave(saveButton);

    await expect
      .poll(
        () =>
          updateSpy.mock.calls.filter(
            ([resource]) => resource === "configuration",
          ).length,
      )
      .toBe(1);

    const { data: persisted } = await baseDataProvider.getOne("configuration", {
      id: 1,
    });
    expect(persisted.config.title).toBe("Reopened");
    expect(persisted.config.taskTypes).toEqual(defaultTaskTypes);

    await titleInput.fill("Reopened Again");
    await expect.element(saveButton).toBeEnabled();
    await pressSave(saveButton);

    await expect
      .poll(async () => {
        const { data } = await baseDataProvider.getOne("configuration", {
          id: 1,
        });
        return data.config?.title;
      })
      .toBe("Reopened Again");
  });

  it("applies a fresh explicit server taskTypes change after reopening Settings with a deferred refetch", async () => {
    const customTaskTypes = [
      { value: "call", label: "Call" },
      { value: "custom-check", label: "Custom check" },
    ];
    const {
      baseDataProvider,
      getGetOneCalls,
      readTaskTypeInputs,
      resolveSecondGetOne,
      screen,
      updateServerTaskTypes,
      updateSpy,
    } = await renderReopenableSettings(defaultTaskTypes);

    await expect.poll(getGetOneCalls).toBe(1);
    await expect
      .element(screen.getByRole("button", { name: /^save$/i }))
      .toBeEnabled();
    await expect.poll(readTaskTypeInputs).toHaveLength(10);

    await screen.getByRole("button", { name: "Toggle Settings" }).click();
    await expect.poll(() => document.querySelector("#tasks")).toBeNull();

    await updateServerTaskTypes(customTaskTypes);

    await screen.getByRole("button", { name: "Toggle Settings" }).click();
    await expect.poll(getGetOneCalls).toBe(2);

    const saveButton = screen.getByRole("button", { name: /^save$/i });
    await expect.element(saveButton).toBeDisabled();

    const titleInput = screen.getByLabelText(/app title/i);
    await titleInput.fill("Custom Save");

    await resolveSecondGetOne();
    await expect.element(saveButton).toBeEnabled();
    await expect.poll(readTaskTypeInputs).toEqual(["Call", "Custom check"]);
    await expect.element(titleInput).toHaveValue("Custom Save");

    await pressSave(saveButton);

    await expect
      .poll(
        () =>
          updateSpy.mock.calls.filter(
            ([resource]) => resource === "configuration",
          ).length,
      )
      .toBe(1);

    const { data: persisted } = await baseDataProvider.getOne("configuration", {
      id: 1,
    });
    expect(persisted.config.title).toBe("Custom Save");
    expect(persisted.config.taskTypes).toEqual(customTaskTypes);
  });

  it("does not migrate cached legacy task types on mobile from restored query data without a successful current read", async () => {
    await page.viewport(390, 844);
    const avery = buildContact({
      id: 48,
      first_name: "Avery",
      last_name: "Test",
    });
    const seededConfig: ConfigurationContextValue = {
      ...defaultConfiguration,
      title: "Cached Mobile Workspace",
      taskTypes: LEGACY_DEFAULT_TASK_TYPES_6F93470B,
    };

    // Case 1: stale restored empty query + failing refetch
    {
      let getConfigCalls = 0;
      const storeRef: { current: Store | null } = { current: null };
      const clientRef: { current: QueryClient | null } = { current: null };
      const StoreAndClientListener = () => {
        storeRef.current = useStoreContext();
        clientRef.current = useQueryClient();
        return null;
      };

      const screen = await render(
        <StoryWrapper
          data={{ contacts: [avery], tasks: [] }}
          dataProvider={{
            getConfiguration: async () => {
              getConfigCalls += 1;
              throw new Error("Network unavailable");
            },
          }}
        >
          <SeedConfigurationStore config={seededConfig} />
          <StoreAndClientListener />
          <DeferredConfigurationLoader
            seedQueryData={(client) => {
              client.setQueryData(
                ["configuration"],
                {},
                { updatedAt: Date.now() - 360000 },
              );
            }}
          />
          <TaskCreateSheet open onOpenChange={() => {}} contact_id={avery.id} />
        </StoryWrapper>,
      );

      await expect.poll(() => getConfigCalls).toBe(1);
      await expect
        .poll(() => clientRef.current?.getQueryState(["configuration"])?.status)
        .toBe("error");

      await screen.getByRole("combobox", { name: /type/i }).click();
      const options = screen.getByRole("listbox");
      await expect
        .element(options.getByRole("option", { name: "Call" }))
        .toBeVisible();
      expect(
        options.getByRole("option", { name: "Verify practice contact" }).all(),
      ).toHaveLength(0);
      expect(storeRef.current?.getItem(CONFIGURATION_STORE_KEY)).toEqual(
        seededConfig,
      );
      expect(
        clientRef.current?.getQueryCache().find({ queryKey: ["configuration"] })
          ?.meta,
      ).toEqual({ persist: false });

      await screen.unmount();
    }

    // Case 2: fresh cached empty query -> zero requests, no migration
    {
      let getConfigCalls = 0;
      const storeRef: { current: Store | null } = { current: null };
      const StoreListener = () => {
        storeRef.current = useStoreContext();
        return null;
      };

      const screen = await render(
        <StoryWrapper
          data={{ contacts: [avery], tasks: [] }}
          dataProvider={{
            getConfiguration: async () => {
              getConfigCalls += 1;
              return {} as ConfigurationContextValue;
            },
          }}
        >
          <SeedConfigurationStore config={seededConfig} />
          <StoreListener />
          <DeferredConfigurationLoader
            seedQueryData={(client) => {
              client.setQueryData(
                ["configuration"],
                {},
                { updatedAt: Date.now() },
              );
            }}
          />
          <TaskCreateSheet open onOpenChange={() => {}} contact_id={avery.id} />
        </StoryWrapper>,
      );

      await screen.getByRole("combobox", { name: /type/i }).click();
      const options = screen.getByRole("listbox");
      await expect
        .element(options.getByRole("option", { name: "Call" }))
        .toBeVisible();
      expect(getConfigCalls).toBe(0);
      expect(
        options.getByRole("option", { name: "Verify practice contact" }).all(),
      ).toHaveLength(0);
      expect(storeRef.current?.getItem(CONFIGURATION_STORE_KEY)).toEqual(
        seededConfig,
      );

      await screen.unmount();
    }

    // Case 3 (nearby case that must still work): stale restored empty query + succeeding refetch -> migrates 9 -> 10
    {
      let getConfigCalls = 0;
      const screen = await render(
        <StoryWrapper
          data={{ contacts: [avery], tasks: [] }}
          dataProvider={{
            getConfiguration: async () => {
              getConfigCalls += 1;
              return {} as ConfigurationContextValue;
            },
          }}
        >
          <SeedConfigurationStore config={seededConfig} />
          <DeferredConfigurationLoader
            seedQueryData={(client) => {
              client.setQueryData(
                ["configuration"],
                {},
                { updatedAt: Date.now() - 360000 },
              );
            }}
          />
          <TaskCreateSheet open onOpenChange={() => {}} contact_id={avery.id} />
        </StoryWrapper>,
      );

      await expect.poll(() => getConfigCalls).toBe(1);
      await screen.getByRole("combobox", { name: /type/i }).click();
      const options = screen.getByRole("listbox");
      await expect
        .poll(
          () =>
            options
              .getByRole("option", { name: "Verify practice contact" })
              .all().length,
        )
        .toBe(1);

      await screen.unmount();
    }
  });
});

describe("resolveConfiguration", () => {
  const cachedWithLegacyDefaults: ConfigurationContextValue = {
    ...defaultConfiguration,
    title: "Practice Workspace",
    currency: "EUR",
    dealStages: [
      { value: "initial", label: "Initial" },
      { value: "won", label: "Won" },
    ],
    taskTypes: LEGACY_DEFAULT_TASK_TYPES_6F93470B,
  };

  it("lets an explicit custom server taskTypes list win over a legacy cache", () => {
    const serverConfig: Partial<ConfigurationContextValue> = {
      title: "Server CRM",
      taskTypes: [
        { value: "call", label: "Call" },
        { value: "custom-check", label: "Custom check" },
      ],
    };

    expect(
      resolveConfiguration(cachedWithLegacyDefaults, serverConfig),
    ).toEqual(serverConfig);
  });

  it("keeps the prior nine task types when explicitly supplied by the server", () => {
    const serverConfig: Partial<ConfigurationContextValue> = {
      title: "Server CRM",
      taskTypes: LEGACY_DEFAULT_TASK_TYPES_6F93470B,
    };

    expect(
      resolveConfiguration(cachedWithLegacyDefaults, serverConfig),
    ).toEqual(serverConfig);
  });

  it("keeps an intentional empty server taskTypes list", () => {
    const serverConfig: Partial<ConfigurationContextValue> = {
      title: "Server CRM",
      taskTypes: [],
    };

    expect(
      resolveConfiguration(cachedWithLegacyDefaults, serverConfig),
    ).toEqual(serverConfig);
  });

  it.each([
    {
      name: "renamed label in cached list",
      taskTypes: LEGACY_DEFAULT_TASK_TYPES_6F93470B.map((item) =>
        item.value === "call" ? { value: "call", label: "Phone call" } : item,
      ),
    },
    {
      name: "reordered cached list",
      taskTypes: [
        LEGACY_DEFAULT_TASK_TYPES_6F93470B[0],
        LEGACY_DEFAULT_TASK_TYPES_6F93470B[2],
        LEGACY_DEFAULT_TASK_TYPES_6F93470B[1],
        ...LEGACY_DEFAULT_TASK_TYPES_6F93470B.slice(3),
      ],
    },
    {
      name: "partial 8-item cached list",
      taskTypes: LEGACY_DEFAULT_TASK_TYPES_6F93470B.slice(0, 8),
    },
    {
      name: "intentional empty cached list",
      taskTypes: [],
    },
    {
      name: "already-refreshed current defaults",
      taskTypes: defaultTaskTypes,
    },
  ])(
    "preserves $name without writing when server configuration is empty",
    ({ taskTypes }) => {
      const cached: Partial<ConfigurationContextValue> = {
        ...cachedWithLegacyDefaults,
        taskTypes,
      };

      expect(resolveConfiguration(cached, {})).toBeNull();
    },
  );

  it("preserves custom cached taskTypes when a non-empty server config omits taskTypes", () => {
    const customTaskTypes = [
      { value: "call", label: "Phone call" },
      { value: "follow-up", label: "Follow-up" },
    ];
    const cached: Partial<ConfigurationContextValue> = {
      ...cachedWithLegacyDefaults,
      taskTypes: customTaskTypes,
    };
    const serverConfig: Partial<ConfigurationContextValue> = {
      title: "Server Title",
      currency: "GBP",
    };

    expect(resolveConfiguration(cached, serverConfig)).toEqual({
      title: "Server Title",
      currency: "GBP",
      taskTypes: customTaskTypes,
    });
  });

  it("refreshes legacy cached taskTypes when a non-empty server config omits taskTypes", () => {
    const serverConfig: Partial<ConfigurationContextValue> = {
      title: "Server Title",
    };

    expect(
      resolveConfiguration(cachedWithLegacyDefaults, serverConfig),
    ).toEqual({
      title: "Server Title",
      taskTypes: defaultTaskTypes,
    });
  });

  it("leaves taskTypes absent when neither server nor cache provides taskTypes", () => {
    const serverConfig: Partial<ConfigurationContextValue> = {
      title: "Server Title",
    };

    expect(resolveConfiguration(undefined, serverConfig)).toEqual(serverConfig);
  });

  it("leaves unrelated cached settings unchanged when refreshing legacy defaults", () => {
    const resolved = resolveConfiguration(cachedWithLegacyDefaults, {});

    expect(resolved).toEqual({
      ...cachedWithLegacyDefaults,
      taskTypes: defaultTaskTypes,
    });
  });
});
