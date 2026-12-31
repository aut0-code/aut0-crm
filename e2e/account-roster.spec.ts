import type { Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { expect, test as base } from "./fixtures";

const adminSupabase = createClient(
  process.env.VITE_SUPABASE_URL ?? "http://127.0.0.1:54341",
  process.env.SERVICE_ROLE_KEY!,
  { auth: { autoRefreshToken: false, persistSession: false } },
);

const PASSWORD = "synthetic-password";

interface Account {
  id: number;
  name: string;
}

interface Workspace {
  group: Account;
  secondPractice: Account;
  firm: Account;
  annex: Account;
  doctors: string[];
  manager: string;
}

const insert = async (table: string, rows: object | object[]) => {
  const { error } = await adminSupabase.from(table).insert(rows);
  if (error) throw new Error(`Failed to seed ${table}: ${error.message}`);
};

const linkInDatabase = (firm: Account, practice: Account) =>
  insert("rcm_practice_links", {
    rcm_company_id: firm.id,
    practice_company_id: practice.id,
  });

const readTable = async (table: string, columns: string, orderBy: string[]) => {
  const query = orderBy.reduce(
    (ordered, column) => ordered.order(column),
    adminSupabase.from(table).select(columns),
  );
  const { data, error } = await query;
  if (error) throw new Error(`Failed to read ${table}: ${error.message}`);
  return data;
};

const readLinks = () =>
  readTable("rcm_practice_links", "rcm_company_id, practice_company_id", [
    "practice_company_id",
  ]);

const readRosterAndHistory = async () => ({
  companies: await readTable("companies", "*", ["id"]),
  contacts: await readTable("contacts", "id, company_id, title", ["id"]),
  memberships: await readTable("contact_company_memberships", "*", [
    "company_id",
    "contact_id",
  ]),
  notes: await readTable("contact_notes", "*", ["id"]),
  activities: await readTable("crm_activity_events", "*", ["id"]),
});

const test = base.extend<{ workspace: Workspace }>({
  workspace: async (
    { page, createSales, createCompany, createContact },
    cb,
  ) => {
    const marker = crypto.randomUUID().slice(0, 8);
    const email = `operator-${marker}@example.invalid`;
    const { id: sales_id } = await createSales({
      first_name: "Riley",
      last_name: "Operator",
      email,
      password: PASSWORD,
    });
    const createAccount = async (label: string): Promise<Account> => {
      const name = `${label} ${marker}`;
      const { id } = await createCompany({ name, salesId: sales_id });
      return { id, name };
    };
    const group = await createAccount("Harbor Surgical Group");
    const secondPractice = await createAccount("Northside Practice");
    const firm = await createAccount("Ledger RCM");
    const annex = await createAccount("Empty Annex");

    const last_name = `Roster-${marker}`;
    const createMember = async (
      first_name: string,
      title: string,
      employer: Account,
      memberships: { account: Account; role: string }[],
    ) => {
      const { id } = await createContact({
        first_name,
        last_name,
        title,
        company_id: employer.id,
        sales_id,
        notes: [{ text: `${first_name} synthetic note ${marker}` }],
      });
      await insert(
        "contact_company_memberships",
        memberships.map(({ account, role }) => ({
          contact_id: id,
          company_id: account.id,
          role,
        })),
      );
      const { error } = await adminSupabase.rpc("log_crm_activity", {
        p_event: {
          source: "e2e",
          source_event_id: `${marker}-${id}`,
          channel: "call",
          direction: "outbound",
          occurred_at: "2026-01-15T15:00:00Z",
          summary: `Synthetic intro call with ${first_name}`,
          contact_id: id,
          company_id: memberships[0].account.id,
        },
      });
      if (error) throw new Error(`Failed to log activity: ${error.message}`);
      return `${first_name} ${last_name}`;
    };
    const doctors = [
      await createMember("Avery", "Surgeon", group, [
        { account: group, role: "doctor" },
      ]),
      await createMember("Blake", "Surgeon", group, [
        { account: group, role: "doctor" },
      ]),
    ];
    const manager = await createMember("Morgan", "Account lead", firm, [
      { account: group, role: "rcm_manager" },
      { account: secondPractice, role: "rcm_manager" },
    ]);
    await linkInDatabase(firm, secondPractice);

    await page.goto("/");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(
      page.getByRole("link", { name: "Contacts", exact: true }),
    ).toBeVisible();

    await cb({ group, secondPractice, firm, annex, doctors, manager });
  },
});

const openAccount = async (page: Page, { id, name }: Account) => {
  await page.goto(`/#/companies/${id}/show`);
  await expect(page.getByRole("heading", { name })).toBeVisible();
};

const openRoster = (page: Page) =>
  page.getByRole("button", { name: /^Contacts \d/ }).click();

const openBillingLinks = async (page: Page) => {
  await page.getByRole("button", { name: "More company actions" }).click();
  await page.getByRole("menuitem", { name: "Billing relationships" }).click();
  await expect(
    page.getByRole("dialog", { name: "Billing relationships" }),
  ).toBeVisible();
};

const rosterRow = (page: Page, name: string) =>
  page.getByRole("link", { name: new RegExp(name) });

const expectRole = async (page: Page, name: string, role: string) => {
  await expect(rosterRow(page, name)).toHaveCount(1);
  await expect(
    rosterRow(page, name).getByText(role, { exact: true }),
  ).toBeVisible();
};

const billingFirms = (page: Page) =>
  page.getByRole("region", { name: "Billing / RCM firms" });

const clientPractices = (page: Page) =>
  page.getByRole("region", { name: "Client practices" });

const noFirmLinked = (page: Page) =>
  page.getByText("No billing or RCM firm is linked yet.");

const followLink = async (
  page: Page,
  links: ReturnType<typeof billingFirms>,
  { id, name }: Account,
) => {
  await openBillingLinks(page);
  await links.getByRole("link", { name }).click();
  await expect(page).toHaveURL(new RegExp(`/companies/${id}/show`));
  await expect(page.getByRole("heading", { name })).toBeVisible();
};

const linkBillingFirm = async (page: Page, { name }: Account) => {
  await page.getByRole("combobox", { name: "Company" }).click();
  await page.getByRole("option", { name }).click();
  await page.getByRole("button", { name: "Link", exact: true }).click();
};

test("shows each roster member once with a role and navigates between practices and their billing firm", async ({
  page,
  workspace: { group, secondPractice, firm, doctors, manager },
}) => {
  await linkInDatabase(firm, group);
  await openAccount(page, group);
  await openRoster(page);

  for (const doctor of doctors) await expectRole(page, doctor, "Doctor");
  await expectRole(page, manager, "RCM manager");

  await followLink(page, billingFirms(page), firm);
  await openBillingLinks(page);
  await expect(clientPractices(page).getByRole("link")).toHaveText([
    group.name,
    secondPractice.name,
  ]);
  await page.keyboard.press("Escape");

  await followLink(page, clientPractices(page), secondPractice);
  await openRoster(page);
  await expectRole(page, manager, "RCM manager");
  for (const doctor of doctors) {
    await expect(rosterRow(page, doctor)).toHaveCount(0);
  }

  await followLink(page, billingFirms(page), firm);
  await followLink(page, clientPractices(page), group);
});

test("saves and removes a billing link without changing the second practice or past activities", async ({
  page,
  workspace: { group, secondPractice, firm },
}) => {
  const before = await readRosterAndHistory();
  const secondPracticeLink = {
    rcm_company_id: firm.id,
    practice_company_id: secondPractice.id,
  };
  expect(before.notes).toHaveLength(3);
  expect(before.activities).toHaveLength(3);
  await openAccount(page, group);
  await openBillingLinks(page);
  await expect(noFirmLinked(page)).toBeVisible();

  await linkBillingFirm(page, firm);
  const linkedFirm = billingFirms(page).getByRole("link", { name: firm.name });
  await expect(linkedFirm).toBeVisible();
  await page.reload();
  await openBillingLinks(page);
  await expect(linkedFirm).toBeVisible();

  expect(await readLinks()).toEqual([
    { rcm_company_id: firm.id, practice_company_id: group.id },
    secondPracticeLink,
  ]);

  await page.getByRole("button", { name: `Unlink ${firm.name}` }).click();
  await expect(noFirmLinked(page)).toBeVisible();
  await page.reload();
  await openBillingLinks(page);
  await expect(noFirmLinked(page)).toBeVisible();

  expect(await readLinks()).toEqual([secondPracticeLink]);
  expect(await readRosterAndHistory()).toEqual(before);
  await openAccount(page, secondPractice);
  await openBillingLinks(page);
  await expect(linkedFirm).toBeVisible();
});

test("explains an account with no contacts and no billing links", async ({
  page,
  workspace: { annex },
}) => {
  await openAccount(page, annex);
  await openRoster(page);

  await expect(page.getByText("No contacts found")).toBeVisible();
  await openBillingLinks(page);
  await expect(noFirmLinked(page)).toBeVisible();
  await expect(
    page.getByText("No client practice is linked yet."),
  ).toBeVisible();
});

test("reports a billing link that someone else already saved and keeps it once", async ({
  page,
  workspace: { group, secondPractice, firm },
}) => {
  await openAccount(page, group);
  await openBillingLinks(page);
  await expect(noFirmLinked(page)).toBeVisible();
  await linkInDatabase(firm, group);

  await linkBillingFirm(page, firm);

  await expect(page.getByRole("alert")).toHaveText(
    "These accounts are already linked.",
  );
  expect(await readLinks()).toEqual([
    { rcm_company_id: firm.id, practice_company_id: group.id },
    { rcm_company_id: firm.id, practice_company_id: secondPractice.id },
  ]);
});

test("changes a company to RCM company and keeps its people, deals and links", async ({
  page,
  isMobile,
  dismissToast,
  workspace: { group, firm },
}) => {
  test.skip(isMobile, "The company type is saved the same way on mobile");
  await linkInDatabase(firm, group);
  await insert("deals", {
    name: "Synthetic pilot",
    company_id: group.id,
    contact_ids: [],
    stage: "initial",
  });
  const readDeals = () => readTable("deals", "*", ["id"]);
  const before = await readRosterAndHistory();
  const dealsBefore = await readDeals();
  const linksBefore = await readLinks();
  expect(dealsBefore).toHaveLength(1);
  expect(linksBefore).toHaveLength(2);
  const companyType = page.getByRole("combobox", { name: /^Type/ });
  await page.goto(`/#/companies/${group.id}`);
  await expect(companyType).toHaveText("Provider");

  await companyType.click();
  await page.getByRole("option", { name: "RCM company", exact: true }).click();
  await page.getByRole("button", { name: "Save" }).click();
  await dismissToast("Element updated");
  await expect
    .poll(async () => (await readRosterAndHistory()).companies)
    .toEqual(
      before.companies.map((company) =>
        company.id === group.id ? { ...company, company_type: "rcm" } : company,
      ),
    );

  await page.goto(`/#/companies/${group.id}`);
  await page.reload();
  await expect(companyType).toHaveText("RCM company");
  const { companies: _, ...rosterBefore } = before;
  expect(await readRosterAndHistory()).toMatchObject(rosterBefore);
  expect(await readDeals()).toEqual(dealsBefore);
  expect(await readLinks()).toEqual(linksBefore);
});

test("shows a recorded current vendor on the card, the companies list and the provider's contacts", async ({
  page,
  isMobile,
  workspace: { group, secondPractice, firm, annex, doctors },
}) => {
  test.skip(isMobile, "The companies side filter is on desktop only");
  await page.setViewportSize({ width: 1280, height: 800 });
  const vendorName = "Meridian Claims Law";
  const before = await readRosterAndHistory();
  const linksBefore = await readLinks();
  const card = page.getByRole("group", { name: "Current vendor" });
  const dialog = page.getByRole("dialog", { name: "Current vendor" });
  await openAccount(page, group);

  await card.getByRole("button", { name: "Add what you know" }).click();
  await dialog.getByLabel("Vendor", { exact: true }).fill(vendorName);
  await dialog.getByLabel("Type", { exact: true }).click();
  await page.getByRole("option", { name: "Law firm", exact: true }).click();
  await dialog.getByLabel("Handles", { exact: true }).click();
  await page.getByRole("option", { name: "NSA disputes", exact: true }).click();
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();
  await page.reload();

  for (const text of [vendorName, "Law firm", "NSA disputes"]) {
    await expect(card.getByText(text, { exact: true })).toBeVisible();
  }

  await page.goto("/#/companies");
  await page.reload();
  const table = page.getByRole("table", { name: "Companies" });
  const rowOf = ({ name }: Account) =>
    table.getByRole("row").filter({ hasText: name });
  await expect(rowOf(group)).toContainText(vendorName);
  for (const other of [secondPractice, firm, annex]) {
    await expect(rowOf(other)).toBeVisible();
  }
  await page
    .getByRole("region", { name: "Companies tools" })
    .getByRole("button", { name: "Current vendor" })
    .click();
  await page.getByRole("option", { name: vendorName }).click();
  for (const other of [secondPractice, firm, annex]) {
    await expect(rowOf(other)).toHaveCount(0);
  }
  await expect(rowOf(group)).toBeVisible();

  for (const doctor of doctors) {
    await openAccount(page, group);
    await openRoster(page);
    // The Overview links its people from recent activity too, outside this table.
    await page
      .getByRole("table", { name: `Contacts at ${group.name}` })
      .getByRole("link", { name: new RegExp(doctor) })
      .click();
    await expect(page).toHaveURL(/\/contacts\/\d+\/show/);
    await page.reload();
    await expect(page.locator('[data-region="details"]')).toContainText(
      `Current vendor${vendorName}`,
    );
  }

  const { companies, ...rosterAfter } = await readRosterAndHistory();
  const { companies: companiesBefore, ...rosterBefore } = before;
  expect(companies).toEqual(
    companiesBefore.map((company) =>
      company.id === group.id
        ? {
            ...company,
            vendor_arrangement: "outside_vendor",
            vendor_name: vendorName,
            vendor_type: "law_firm",
            vendor_handles: "NSA disputes",
            vendor_learned_on: expect.any(String),
            vendor_recorded_by: company.sales_id,
          }
        : company,
    ),
  );
  expect(rosterAfter).toEqual(rosterBefore);
  expect(await readLinks()).toEqual(linksBefore);
});
