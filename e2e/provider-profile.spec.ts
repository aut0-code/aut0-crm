import type { Page } from "@playwright/test";
import { adminSupabase, expect, test as base } from "./fixtures";

const PASSWORD = "synthetic-password";
const OPERATOR = "Riley Operator";
const LOAD_ERROR = "Provider research could not be loaded.";
const CLOSED_ERROR =
  "This follow-up is already completed, so nothing was saved.";
const NO_RESEARCH = "Research not available";
const RESEARCH_READ = /\/rest\/v1\/contact_research\?/;
const RESTRICTION_READ = /\/rest\/v1\/contact_restrictions\?/;
const RETRIES_TIMEOUT = 20_000;

const VIEWPORTS = [
  { width: 1280, height: 800 },
  { width: 390, height: 844 },
];

type ProviderName = "avery" | "blake" | "casey";

interface Workspace {
  marker: string;
  npi: string;
  salesId: number;
  ids: Record<ProviderName, number>;
}

interface SavedTask {
  id: number;
  text: string;
  sales_id: number;
  due_date: string;
  done_date: string | null;
}

const unwrap = <T>({ data, error }: { data: T; error: unknown }) => {
  if (error) throw error;
  return data as NonNullable<T>;
};

const insert = async (table: string, row: object) => {
  unwrap(await adminSupabase.from(table).insert(row));
};

const addResearch = async (
  contact_id: number,
  marker: string,
  snapshot: object,
) => {
  const source = unwrap(
    await adminSupabase
      .from("contact_sources")
      .insert({
        source: "provider_export",
        source_id: `HIDDEN-${marker}-${contact_id}`,
        contact_id,
      })
      .select("id")
      .single(),
  );
  await insert("contact_research_snapshots", {
    contact_source_id: source.id,
    snapshot_key: `HIDDEN-${marker}`,
    captured_at: "2024-12-01T12:00:00Z",
    in_working_cohort: true,
    ...snapshot,
  });
};

const test = base.extend<{ workspace: Workspace }>({
  workspace: async (
    { page, createSales, createCompany, createContact },
    cb,
  ) => {
    const marker = crypto.randomUUID().slice(0, 8);
    const email = `operator-${marker}@example.invalid`;
    const { id: salesId } = await createSales({
      first_name: "Riley",
      last_name: "Operator",
      email,
      password: PASSWORD,
    });
    const addCompany = async (label: string): Promise<number> =>
      (await createCompany({ name: `${label} ${marker}`, salesId })).id;
    const harbor = await addCompany("Harbor");
    const northside = await addCompany("Northside");
    const firm = await addCompany("Ledger RCM");
    const addProvider = async (
      first_name: string,
      company_id: number,
    ): Promise<number> => {
      const { id } = await createContact({
        first_name,
        last_name: `Profile-${marker}`,
        title: "Surgeon",
        company_id,
        sales_id: salesId,
        notes: [{ text: "Synthetic note", date: new Date().toISOString() }],
      });
      await insert("contact_company_memberships", {
        contact_id: id,
        company_id,
        role: "doctor",
      });
      return id;
    };
    const avery = await addProvider("Avery", harbor);
    const blake = await addProvider("Blake", harbor);
    const casey = await addProvider("Casey", northside);

    const npi = `9${String(Date.now()).slice(-9)}`;
    await insert("contact_identifiers", {
      contact_id: avery,
      type: "npi",
      value: npi,
    });
    await addResearch(avery, marker, {
      scores: { research: 87, working_priority: 0 },
      sales_profile: "Synthetic sales profile",
      relationship_flags: { known: true, prior_client: false, referred: null },
    });
    await addResearch(blake, marker, { relationship_flags: { known: null } });
    await insert("rcm_practice_links", {
      rcm_company_id: firm,
      practice_company_id: northside,
    });
    await insert("contact_restrictions", {
      contact_id: casey,
      source: "manual",
      reason_code: "requested",
    });

    await page.goto("/");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(
      page.getByRole("link", { name: "Contacts", exact: true }),
    ).toBeVisible();

    await cb({ marker, npi, salesId, ids: { avery, blake, casey } });
  },
});

const openProfile = (page: Page, id: number) =>
  page.goto(`/#/contacts/${id}/show?tab=details`);

const openFollowUps = (page: Page, id: number) =>
  page.goto(`/#/contacts/${id}/show?tab=tasks`);

const researchCard = (page: Page) =>
  page.getByRole("region", { name: "Provider research" });

const profileValue = (page: Page, label: string) =>
  researchCard(page)
    .getByRole("term")
    .filter({ hasText: new RegExp(`^${label}$`) })
    .locator("xpath=following-sibling::dd");

const expectProfile = async (page: Page, values: Record<string, string>) => {
  for (const [label, value] of Object.entries(values)) {
    await expect(profileValue(page, label)).toHaveText(value);
  }
};

const answerStyle = (page: Page, label: string) =>
  profileValue(page, label)
    .locator("span")
    .evaluate((chip) => getComputedStyle(chip).borderTopStyle);

const refuse = (page: Page, read: RegExp) =>
  page.route(read, (route) =>
    route.fulfill({ status: 500, json: { message: "synthetic failure" } }),
  );

const followUpsCard = (page: Page) =>
  page.locator('[data-region="follow-ups"]');

const followUpRow = (page: Page, text: string) =>
  followUpsCard(page).getByRole("listitem").filter({ hasText: text });

const followUpCheckbox = (page: Page, text: string) =>
  followUpsCard(page).getByRole("checkbox", { name: `Mark done: ${text}` });

const openActions = (page: Page, text: string) =>
  followUpRow(page, text).getByRole("button", { name: text }).click();

const expectOneAssignee = async (page: Page, text: string) => {
  await openActions(page, text);
  await expect(page.getByText(/^Assigned to/)).toHaveText([
    `Assigned to ${OPERATOR}`,
  ]);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toBeHidden();
};

const daysFromNow = (days: number) => {
  const date = new Date();
  date.setDate(date.getDate() + days);
  date.setHours(15, 30, 0, 0);
  return date;
};

const toInputValue = (date: Date) => {
  const pad = (part: number) => String(part).padStart(2, "0");
  const day = [date.getFullYear(), date.getMonth() + 1, date.getDate()];
  return `${day.map(pad).join("-")}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

const toDayLabel = (date: Date) =>
  date.toLocaleDateString("en-US", { month: "short", day: "numeric" });

const readTasks = async (contactId: number): Promise<SavedTask[]> => {
  const tasks: SavedTask[] = unwrap(
    await adminSupabase
      .from("tasks")
      .select("id, text, sales_id, due_date, done_date")
      .eq("contact_id", contactId)
      .order("id"),
  );
  return tasks.map((task) => ({
    ...task,
    due_date: new Date(task.due_date).toISOString(),
  }));
};

const addOverdueTask = async ({ salesId, ids }: Workspace, text: string) => {
  const due = daysFromNow(-3);
  await insert("tasks", {
    contact_id: ids.avery,
    sales_id: salesId,
    type: "call",
    text,
    due_date: due.toISOString(),
  });
  return due;
};

for (const viewport of VIEWPORTS) {
  test.describe(`at ${viewport.width}px`, () => {
    test.use({ viewport });

    test("tells research, unknown and missing values apart, with their source", async ({
      page,
      workspace: { marker, npi, ids },
    }) => {
      const card = researchCard(page);

      await openProfile(page, ids.avery);
      await expectProfile(page, {
        Suppression: "Not suppressed",
        Priority: "Yes",
        NPI: npi,
        "Practices and firms": `Harbor ${marker}Doctor`,
        "Sales profile": "Synthetic sales profile",
        "Score: Research": "87",
        "Score: Working priority": "0",
        "Known relationship": "Yes",
        "Prior client": "No",
        Referred: "Unknown",
      });
      await expect(card).toContainText("Provider export");
      await expect(card).toContainText("Captured Dec 1, 2024");
      await expect(card).not.toContainText("HIDDEN");
      expect(await answerStyle(page, "Prior client")).toBe("solid");
      expect(await answerStyle(page, "Referred")).toBe("dashed");

      await openProfile(page, ids.blake);
      await expectProfile(page, {
        Suppression: "Not suppressed",
        Priority: "Yes",
        NPI: "",
        "Sales profile": "",
        "Known relationship": "Unknown",
      });
      await expect(card).toContainText(NO_RESEARCH);
      await expect(card).not.toContainText("Score:");

      await openProfile(page, ids.casey);
      await expectProfile(page, {
        Suppression: "Suppressed",
        Priority: "Unknown",
        NPI: "",
        "Practices and firms": `Northside ${marker}DoctorLedger RCM ${marker}Billing firm`,
        "Sales profile": "",
        "Known relationship": "Unknown",
      });
      await expect(card).toContainText(NO_RESEARCH);
    });

    test("recovers from a failed read and never guesses the suppression", async ({
      page,
      workspace: { ids },
    }) => {
      test.slow();
      const card = researchCard(page);
      const alert = card.getByRole("alert");

      await refuse(page, RESEARCH_READ);
      await openProfile(page, ids.casey);
      await expect(alert).toContainText(LOAD_ERROR, {
        timeout: RETRIES_TIMEOUT,
      });
      await expectProfile(page, { Suppression: "Suppressed" });
      await expect(card).not.toContainText(NO_RESEARCH);

      await openProfile(page, ids.avery);
      await expect(alert).toContainText(LOAD_ERROR, {
        timeout: RETRIES_TIMEOUT,
      });
      await page.unroute(RESEARCH_READ);
      await card.focus();
      await page.keyboard.press("Tab");
      await expect(card.getByRole("button", { name: "Retry" })).toBeFocused();
      await page.keyboard.press("Enter");
      await expectProfile(page, {
        "Sales profile": "Synthetic sales profile",
        "Score: Research": "87",
      });
      await expect(alert).toBeHidden();
      await expect(card).toBeFocused();

      await refuse(page, RESTRICTION_READ);
      await page.reload();
      await expect(profileValue(page, "Suppression")).toHaveText("Checking");
      await expect(profileValue(page, "Suppression")).toHaveText(
        "Could not be checked",
        { timeout: RETRIES_TIMEOUT },
      );
    });

    test("schedules, reschedules and completes follow-ups that stay saved", async ({
      page,
      workspace,
      dismissToast,
    }) => {
      test.slow();
      const { marker, salesId, ids } = workspace;
      const overdue = `Overdue ${marker}`;
      const planned = `Planned ${marker}`;
      const overdueDue = await addOverdueTask(workspace, overdue);
      const firstDue = daysFromNow(14);
      const laterDue = daysFromNow(30);

      await openFollowUps(page, ids.avery);
      await expect(followUpRow(page, overdue)).toContainText(
        toDayLabel(overdueDue),
      );
      await expectOneAssignee(page, overdue);

      await followUpsCard(page)
        .getByRole("button", { name: "Add follow-up" })
        .click();
      const form = page.getByRole("dialog");
      await form.getByLabel("Description").fill(planned);
      await form.getByLabel("Due date").fill(toInputValue(firstDue));
      await form.getByRole("button", { name: "Save" }).click();
      await dismissToast("Task added");
      await expect(followUpRow(page, planned)).toHaveCount(1);
      await expect(followUpRow(page, planned)).toContainText(
        toDayLabel(firstDue),
      );
      await expectOneAssignee(page, planned);

      await openActions(page, planned);
      await page.getByRole("menuitem", { name: "Edit" }).click();
      await expect(form.getByLabel("Description")).toHaveValue(planned);
      await form.getByLabel("Due date").fill(toInputValue(laterDue));
      await form.getByRole("button", { name: "Save" }).click();
      await expect(form).toBeHidden();
      if (viewport.width >= 768) await dismissToast("Task updated");
      const open = [
        {
          text: overdue,
          sales_id: salesId,
          due_date: overdueDue.toISOString(),
          done_date: null,
        },
        {
          text: planned,
          sales_id: salesId,
          due_date: laterDue.toISOString(),
          done_date: null,
        },
      ];
      await expect.poll(() => readTasks(ids.avery)).toMatchObject(open);
      await page.reload();
      await expect(followUpRow(page, planned)).toContainText(
        toDayLabel(laterDue),
      );

      await page.goto("/#/");
      await expect(
        followUpsCard(page).getByRole("heading", { name: "Overdue 1" }),
      ).toBeVisible();
      await expect(followUpCheckbox(page, overdue)).toBeVisible();

      await openFollowUps(page, ids.avery);
      for (const text of [overdue, planned]) {
        await followUpCheckbox(page, text).click();
        await dismissToast("Follow-up marked done");
        await expect(page.getByText("Follow-up marked done")).toHaveCount(0);
      }
      await expect
        .poll(() => readTasks(ids.avery))
        .toMatchObject(
          open.map((task) => ({ ...task, done_date: expect.any(String) })),
        );

      await page.reload();
      for (const [text, due] of [
        [overdue, overdueDue],
        [planned, laterDue],
      ] as const) {
        await expect(followUpRow(page, text)).toHaveCount(1);
        await expect(followUpRow(page, text)).toContainText(toDayLabel(due));
        await expect(followUpCheckbox(page, text)).toBeChecked();
        await expect(followUpCheckbox(page, text)).toBeDisabled();
        await expectOneAssignee(page, text);
        await openActions(page, text);
        await expect(page.getByRole("menuitem")).toHaveText(["Delete"]);
        await page.keyboard.press("Escape");
        await expect(page.getByRole("menu")).toBeHidden();
      }

      await page.goto("/#/");
      await expect(followUpsCard(page)).toContainText("No follow-ups yet");
      await expect(followUpsCard(page)).not.toContainText("Overdue");
    });

    test("refuses to reschedule a follow-up that was completed elsewhere", async ({
      page,
      workspace,
    }) => {
      const { marker, ids } = workspace;
      const text = `Overdue ${marker}`;
      const due = await addOverdueTask(workspace, text);
      await openFollowUps(page, ids.avery);
      await expect(followUpCheckbox(page, text)).toBeEnabled();
      unwrap(
        await adminSupabase
          .from("tasks")
          .update({ done_date: new Date().toISOString() })
          .eq("contact_id", ids.avery),
      );
      const completed = await readTasks(ids.avery);

      await openActions(page, text);
      await page
        .getByRole("menuitem", { name: "Postpone to tomorrow" })
        .click();

      await expect(page.getByText(CLOSED_ERROR)).toBeVisible();
      await expect(followUpCheckbox(page, text)).toBeChecked();
      await expect(followUpRow(page, text)).toContainText(toDayLabel(due));
      expect(await readTasks(ids.avery)).toEqual(completed);
    });
  });
}
