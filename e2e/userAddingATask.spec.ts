import { createClient } from "@supabase/supabase-js";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

const LEGACY_TASK_TYPES = [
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

const openTaskForm = async (page: Page, isMobile: boolean) => {
  if (isMobile) {
    await page.getByRole("button", { name: "Create" }).click();
    await page.getByRole("menuitem", { name: "Task" }).click();
  } else {
    await page.getByRole("button", { name: "Add Task" }).click();
  }
};

const replaceCachedTaskTypes = (page: Page, taskTypes: unknown[]) =>
  page.evaluate((staleTaskTypes) => {
    const key = "RaStoreCRM.app.configuration";
    const cached = localStorage.getItem(key);
    if (!cached) throw new Error(`Missing ${key} in localStorage`);
    localStorage.setItem(
      key,
      JSON.stringify({ ...JSON.parse(cached), taskTypes: staleTaskTypes }),
    );
  }, taskTypes);

test.describe("user adding a task", () => {
  let salesId: number;
  let companyId: number;

  test.beforeEach(async ({ createSales, createContact, createCompany }) => {
    const sales = await createSales({
      first_name: "John",
      last_name: "Doe",
      email: "john@doe.com",
      password: "password",
    });
    salesId = sales.id;

    const company = await createCompany({
      name: "Smith Corp",
      salesId: sales.id,
    });
    companyId = company.id;

    await createContact({
      first_name: "Jane",
      last_name: "Smith",
      title: "CEO",
      sales_id: sales.id,
      company_id: company.id,
      notes: [{ text: "Met at a conference." }],
    });

    await createContact({
      first_name: "Bob",
      last_name: "Johnson",
      title: "CTO",
      sales_id: sales.id,
      company_id: company.id,
    });

    await createContact({
      first_name: "Alice",
      last_name: "Williams",
      title: "CFO",
      sales_id: sales.id,
      company_id: company.id,
    });
  });
  test("user adding a task", async ({ page, isMobile, menu, dismissToast }) => {
    await page.goto("/");
    await page.getByLabel("Email").fill("john@doe.com");
    await page.getByLabel("Password").fill("password");
    await page.getByRole("button", { name: "Sign in" }).click();

    await expect(page).toHaveTitle(/aut0 CRM/);
    await expect(page.getByText("Latest Activity")).toBeVisible();

    await menu.goToContacts();
    await page.waitForLoadState("networkidle");

    await page.getByText("Jane Smith").click();
    await page.waitForLoadState("networkidle");

    if (isMobile) {
      await page.getByRole("button", { name: "Create" }).click();
      await page.getByRole("menuitem", { name: "Task" }).click();
    } else {
      await page.getByRole("button", { name: "Add Task" }).click();
    }
    await page.getByLabel("Description *").fill("Follow up with Jane");
    await page.getByLabel("Due date").fill("2026-04-11T21:00");
    await page.getByLabel("Type").click();
    await page.getByRole("option", { name: "Call" }).click();

    await page.getByRole("button", { name: "Save" }).click();

    // Mobile shows no success snackbar
    if (!isMobile) {
      await dismissToast("Task added");
    }

    if (isMobile) {
      await expect(page.getByLabel("Description *")).toBeHidden();
      await expect(page.getByText("1 task")).toBeVisible();
      await page.getByText("1 task").click();

      await expect(page.getByText("Follow up with Jane")).toBeVisible();
      await expect(page.getByText("due 4/11/2026, 9:00:00 PM")).toBeVisible();
    } else {
      await expect(page.getByText("Tasks")).toBeVisible();

      await expect(page.getByText("Tasks").locator("..")).toHaveText(
        /Follow up with Jane/,
      );
      await menu.goToDashboard();

      await expect(page.getByText("Upcoming Tasks")).toBeVisible();
      await expect(
        page.getByText("Upcoming Tasks").locator("../.."),
      ).toHaveText(/Follow up with Jane/);
      await expect(
        page.getByText("Follow up with Jane").locator(".."),
      ).toHaveText(
        "Call Follow up with Janedue 4/11/2026, 9:00:00 PM (Re: Jane Smith)",
      );
    }
  });

  test("user adding a verify practice contact task", async ({
    page,
    isMobile,
    menu,
    dismissToast,
    createContact,
  }) => {
    const avery = await createContact({
      first_name: "Avery",
      last_name: "Test",
      title: "Office Manager",
      sales_id: salesId,
      company_id: companyId,
    });

    await page.goto("/");
    await page.getByLabel("Email").fill("john@doe.com");
    await page.getByLabel("Password").fill("password");
    await page.getByRole("button", { name: "Sign in" }).click();

    await expect(page).toHaveTitle(/aut0 CRM/);
    await expect(page.getByText("Latest Activity")).toBeVisible();

    await menu.goToContacts();
    await page.waitForLoadState("networkidle");

    await page.getByText("Avery Test").click();
    await page.waitForLoadState("networkidle");

    if (isMobile) {
      await page.getByRole("button", { name: "Create" }).click();
      await page.getByRole("menuitem", { name: "Task" }).click();
    } else {
      await page.getByRole("button", { name: "Add Task" }).click();
    }

    const dueDateInput = "2027-04-12T15:30";
    const expectedDueDate = await page.evaluate(
      (value) => new Date(value).toISOString(),
      dueDateInput,
    );

    await page.getByLabel("Description *").fill("Confirm office line");
    await page.getByLabel("Due date").fill(dueDateInput);
    await page.getByLabel("Type").click();
    await expect(
      page.getByRole("option", { name: "Verify practice contact" }),
    ).toHaveCount(1);
    await expect(page.getByRole("option", { name: "Call" })).toBeVisible();
    await page.getByRole("option", { name: "Verify practice contact" }).click();

    await page.getByRole("button", { name: "Save" }).click();

    if (!isMobile) {
      await dismissToast("Task added");
    }

    if (isMobile) {
      await expect(page.getByLabel("Description *")).toBeHidden();
      await expect(page.getByText("1 task")).toBeVisible();
      await page.getByText("1 task").click();

      await expect(
        page.getByText("Verify practice contact", { exact: true }),
      ).toBeVisible();
      await expect(page.getByText("Confirm office line")).toBeVisible();
    } else {
      await expect(page.getByText("Tasks")).toBeVisible();
      await expect(page.getByText("Tasks").locator("..")).toHaveText(
        /Verify practice contact\s+Confirm office line/,
      );
    }

    const supabase = createClient(
      process.env.VITE_SUPABASE_URL ?? "http://127.0.0.1:54341",
      process.env.SERVICE_ROLE_KEY!,
      { auth: { autoRefreshToken: false, persistSession: false } },
    );
    const { data: tasks, error } = await supabase
      .from("tasks")
      .select("contact_id, text, due_date, type")
      .eq("contact_id", avery.id);

    expect(error).toBeNull();
    expect(tasks).toHaveLength(1);
    const [savedTask] = tasks ?? [];
    expect(savedTask).toMatchObject({
      contact_id: avery.id,
      text: "Confirm office line",
      type: "verify-practice-contact",
    });
    expect(new Date(savedTask.due_date).toISOString()).toBe(expectedDueDate);
  });

  test("returning user with stale cached task types gets verify practice contact", async ({
    page,
    isMobile,
    dismissToast,
    createSales,
    createContact,
  }) => {
    const supabase = createClient(
      process.env.VITE_SUPABASE_URL ?? "http://127.0.0.1:54341",
      process.env.SERVICE_ROLE_KEY!,
      { auth: { autoRefreshToken: false, persistSession: false } },
    );
    const emptyServerConfiguration = { id: 1, config: {} };
    const { error: seedError } = await supabase
      .from("configuration")
      .insert(emptyServerConfiguration);
    expect(seedError).toBeNull();

    const admin = await createSales({
      first_name: "Ada",
      last_name: "Admin",
      email: "ada@example.invalid",
      password: "password",
      administrator: true,
    });
    const avery = await createContact({
      first_name: "Avery",
      last_name: "Test",
      sales_id: admin.id,
      company_id: companyId,
    });

    await page.goto("/");
    await page.getByLabel("Email").fill("ada@example.invalid");
    await page.getByLabel("Password").fill("password");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByText("Latest Activity")).toBeVisible();

    await page.goto(`/#/contacts/${avery.id}/show`);
    await openTaskForm(page, isMobile);
    await page.getByLabel("Description *").fill("Confirm office line");
    await page.getByLabel("Due date").fill("2027-04-12T15:30");
    await page.getByLabel("Type").click();
    await page.getByRole("option", { name: "Verify practice contact" }).click();
    await page.getByRole("button", { name: "Save" }).click();
    if (isMobile) {
      await expect(page.getByText("1 task")).toBeVisible();
    } else {
      await dismissToast("Task added");
    }

    await test.step("seed the configuration cache, then make its task types stale", async () => {
      await page.reload();
      await expect(page.getByText("Avery Test").first()).toBeVisible();
      await replaceCachedTaskTypes(page, LEGACY_TASK_TYPES);
    });

    for (const reload of ["first", "second"]) {
      await test.step(`${reload} reload`, async () => {
        await page.reload();
        if (isMobile) {
          await page.getByText("1 task").click();
        }
        await openTaskForm(page, isMobile);
        await page.getByLabel("Type").click();

        await expect(
          page.getByRole("option", { name: "Call", exact: true }),
        ).toHaveCount(1);
        await expect(
          page.getByRole("option", {
            name: "Verify practice contact",
            exact: true,
          }),
        ).toHaveCount(1);
        await expect(page.getByText("Confirm office line")).toHaveText(
          "Verify practice contact Confirm office line",
        );
      });
    }

    const { data: configurations, error } = await supabase
      .from("configuration")
      .select("id, config");
    expect(error).toBeNull();
    expect(configurations).toEqual([emptyServerConfiguration]);
  });
});
