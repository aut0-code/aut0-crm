import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import {
  type Browser,
  devices,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { addDays, format, set } from "date-fns";
import { expect, resetDb, test as base } from "./fixtures";

const SUPABASE_URL = process.env.VITE_SUPABASE_URL ?? "http://127.0.0.1:54341";
const START_TIMEOUT = 20_000;
const VIEWPORTS = {
  desktop: devices["Desktop Chrome"],
  mobile: devices["Pixel 5"],
};
const OPERATOR = {
  first_name: "Olive",
  last_name: "Operator",
  email: "olive@example.invalid",
  password: "synthetic-password",
};
const FOLLOW_UP = "Confirm the synthetic follow-up";
const ROW_COUNT = "database rows for the saved follow-up";

interface App {
  url: string;
  start: () => Promise<void>;
  stop: () => Promise<void>;
}

interface FollowUp {
  contactId: number;
  dueDate: Date;
}

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer().once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() =>
        address && typeof address === "object"
          ? resolve(address.port)
          : reject(new Error("No free port")),
      );
    });
  });

const isServing = (url: string) =>
  fetch(url).then(
    ({ ok }) => ok,
    () => false,
  );

const createApp = (port: number): App => {
  const url = `http://127.0.0.1:${port}`;
  let server: ChildProcess | undefined;
  return {
    url,
    start: async () => {
      server = spawn(
        process.execPath,
        [
          ...["node_modules/vite/bin/vite.js", "preview"],
          ...["--host", "127.0.0.1", "--port", String(port), "--strictPort"],
          // Vite allows one preview per project, and a lane already serves one.
          "--bypass-lock",
        ],
        { stdio: "ignore" },
      );
      await expect
        .poll(() => isServing(url), {
          message: "the app did not start",
          timeout: START_TIMEOUT,
        })
        .toBe(true);
    },
    stop: async () => {
      const running = server;
      server = undefined;
      if (!running || running.exitCode !== null) return;
      const exited = new Promise((resolve) => running.once("exit", resolve));
      running.kill();
      await exited;
      expect(await isServing(url), "the stopped app still answers").toBe(false);
    },
  };
};

const test = base.extend<{ app: App }>({
  // eslint-disable-next-line no-empty-pattern
  app: async ({}, cb) => {
    const app = createApp(await freePort());
    try {
      await app.start();
      await cb(app);
    } finally {
      await app.stop();
    }
  },
});

const readTaskRows = async () => {
  const supabase = createClient(SUPABASE_URL, process.env.SERVICE_ROLE_KEY!, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data, error } = await supabase
    .from("tasks")
    .select("id, contact_id, type, text, due_date");
  if (error) throw new Error(`Failed to read tasks: ${error.message}`);
  return data;
};

const signInAfresh = async (
  browser: Browser,
  url: string,
  viewport: keyof typeof VIEWPORTS,
) => {
  const context = await browser.newContext({
    ...VIEWPORTS[viewport],
    baseURL: url,
    // page.route cannot see requests that a service worker makes.
    serviceWorkers: "block",
  });
  const page = await context.newPage();
  await page.goto("/");
  await page.getByLabel("Email").fill(OPERATOR.email);
  await page.getByLabel("Password").fill(OPERATOR.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(
    page.getByRole("link", { name: "Contacts", exact: true }),
  ).toBeVisible();
  return page;
};

const openAveryTasks = async (page: Page, contactId: number) => {
  await page.goto(`/#/contacts/${contactId}/show?tab=tasks`);
  await expect(page.getByText("Avery Test").first()).toBeVisible();
};

const saveCall = async (
  page: Page,
  isMobile: boolean,
  { contactId, dueDate }: FollowUp,
) => {
  await openAveryTasks(page, contactId);
  if (isMobile) {
    await page.getByRole("button", { name: "Create" }).click();
    await page.getByRole("menuitem", { name: "Task" }).click();
  } else {
    await page
      .locator('[data-region="header"]')
      .getByRole("button", { name: "Add follow-up" })
      .click();
  }
  await page.getByLabel("Description *").fill(FOLLOW_UP);
  await page.getByLabel("Due date").fill(format(dueDate, "yyyy-MM-dd'T'HH:mm"));
  await page.getByLabel("Type").click();
  await page.getByRole("option", { name: "Call", exact: true }).click();

  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().includes("/rest/v1/tasks"),
  );
  await page.getByRole("button", { name: "Save" }).click();
  expect((await saved).status()).toBe(201);
  await expect(page.getByLabel("Description *")).toBeHidden();
};

const dropTaskWrites = (page: Page) =>
  page.route("**/rest/v1/tasks**", (route) =>
    route.request().method() === "POST"
      ? route.fulfill({
          status: 201,
          headers: { "access-control-allow-origin": "*" },
          json: { ...route.request().postDataJSON(), id: 1 },
        })
      : route.continue(),
  );

const expectSavedOnce = async (
  browser: Browser,
  url: string,
  { contactId, dueDate }: FollowUp,
) => {
  const rows = await readTaskRows();
  expect(rows, ROW_COUNT).toHaveLength(1);
  const [row] = rows;
  expect({ ...row, due_date: new Date(row.due_date).toISOString() }).toEqual({
    id: expect.any(Number),
    contact_id: contactId,
    type: "call",
    text: FOLLOW_UP,
    due_date: dueDate.toISOString(),
  });

  for (const viewport of ["desktop", "mobile"] as const) {
    await test.step(`fresh ${viewport} session`, async () => {
      const page = await signInAfresh(browser, url, viewport);
      await openAveryTasks(page, contactId);

      const label = page.getByText(FOLLOW_UP);
      await expect(label).toHaveCount(1);
      if (viewport === "desktop") {
        const followUp = page
          .locator('[data-region="follow-ups"]')
          .getByRole("listitem");
        await expect(followUp).toHaveCount(1);
        await expect(followUp).toContainText(format(dueDate, "MMM d"));
      } else {
        await expect(label).toHaveText(`Call ${FOLLOW_UP}`);
        await expect(label.locator("..")).toContainText(
          `due ${dueDate.toLocaleString("en-US")}`,
        );
        const taskIds = page.locator('[id^="checkbox-list-label-"]');
        await expect(taskIds).toHaveCount(1);
        await expect(taskIds).toHaveId(`checkbox-list-label-${row.id}`);
      }
      await page.context().close();
    });
  }
  return row;
};

const recordReceipt = (testInfo: TestInfo, description: string) =>
  testInfo.annotations.push({ type: "receipt", description });

test.describe("saved follow-up persistence", () => {
  test.describe.configure({ timeout: 90_000 });
  test.skip(
    !existsSync("dist/index.html"),
    "Needs a build of the app. Run make build-e2e first.",
  );

  let seedFollowUp: () => Promise<FollowUp>;
  let saveThenRestart: (
    followUp: FollowUp,
    options?: { dropWrite: boolean },
  ) => Promise<void>;

  test.beforeEach(
    async ({ app, browser, isMobile, createSales, createContact }) => {
      const config = await fetch(`${app.url}/config.js`);
      expect(
        await config.text(),
        "dist/config.js must point at the tested stack. Run make config-e2e.",
      ).toContain(JSON.stringify(SUPABASE_URL));

      seedFollowUp = async () => {
        const sales = await createSales(OPERATOR);
        const contact = await createContact({
          first_name: "Avery",
          last_name: "Test",
          sales_id: sales.id,
        });
        const dueDate = set(addDays(new Date(), 1), {
          hours: 15,
          minutes: 30,
          seconds: 0,
          milliseconds: 0,
        });
        return { contactId: contact.id, dueDate };
      };

      saveThenRestart = async (
        followUp,
        { dropWrite } = { dropWrite: false },
      ) => {
        const viewport = isMobile ? "mobile" : "desktop";
        const page = await signInAfresh(browser, app.url, viewport);
        if (dropWrite) await dropTaskWrites(page);
        await saveCall(page, isMobile, followUp);
        await page.context().close();
        await app.stop();
        await app.start();
      };
    },
  );

  test("a saved follow-up survives an app restart", async ({
    app,
    browser,
  }, testInfo) => {
    const followUp = await seedFollowUp();

    await saveThenRestart(followUp);

    const row = await expectSavedOnce(browser, app.url, followUp);
    recordReceipt(
      testInfo,
      `rows=1 id=${row.id} contact_id=${row.contact_id} type=${row.type} due_date=${row.due_date}`,
    );
  });

  test("a dropped write fails the same check until a reset", async ({
    app,
    browser,
  }, testInfo) => {
    const dropped = await seedFollowUp();
    await saveThenRestart(dropped, { dropWrite: true });

    expect(await readTaskRows()).toEqual([]);
    await expect(expectSavedOnce(browser, app.url, dropped)).rejects.toThrow(
      ROW_COUNT,
    );
    recordReceipt(testInfo, "dropped write: rows=0, check failed");

    await resetDb();
    const replayed = await seedFollowUp();
    await saveThenRestart(replayed);

    const row = await expectSavedOnce(browser, app.url, replayed);
    recordReceipt(testInfo, `after reset: rows=1 id=${row.id}, check passed`);
  });
});
