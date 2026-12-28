import type { Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { expect, test as base } from "./fixtures";

const adminSupabase = createClient(
  process.env.VITE_SUPABASE_URL ?? "http://127.0.0.1:54341",
  process.env.SERVICE_ROLE_KEY!,
  { auth: { autoRefreshToken: false, persistSession: false } },
);

const PASSWORD = "synthetic-password";
const VIEWPORTS = [
  { width: 1280, height: 800 },
  { width: 390, height: 844 },
];

type ProspectName = "Avery" | "Blake" | "Casey";

interface Workspace {
  salesId: number;
  marker: string;
  harbor: string;
}

const insert = async (table: string, rows: object | object[]) => {
  const { error } = await adminSupabase.from(table).insert(rows);
  if (error) throw new Error(`Failed to seed ${table}: ${error.message}`);
};

const addToCohort = async (contactId: number, marker: string) => {
  const { data, error } = await adminSupabase
    .from("contact_sources")
    .insert({
      source: "prospect-list",
      source_id: `${marker}-${contactId}`,
      contact_id: contactId,
    })
    .select("id")
    .single();
  if (error) throw new Error(`Failed to seed a source: ${error.message}`);
  await insert("contact_research_snapshots", {
    contact_source_id: data.id,
    snapshot_key: marker,
    captured_at: new Date().toISOString(),
    in_working_cohort: true,
  });
};

const test = base.extend<{ workspace: Workspace }>({
  // Restricted contacts outlive resetDb, so each test only looks at its own operator's contacts.
  workspace: async (
    { page, createSales, createCompany, createContact },
    cb,
  ) => {
    const marker = crypto.randomUUID().slice(0, 8);
    const email = `operator-${marker}@example.invalid`;
    const sales = await createSales({
      first_name: "Riley",
      last_name: "Operator",
      email,
      password: PASSWORD,
    });
    const harborName = `Harbor ${marker}`;
    const harbor = await createCompany({ name: harborName, salesId: sales.id });
    const northside = await createCompany({
      name: `Northside ${marker}`,
      salesId: sales.id,
    });
    const createProspect = (
      first_name: ProspectName,
      title: string,
      company_id: number,
    ) =>
      createContact({
        first_name,
        last_name: `Prospect-${marker}`,
        title,
        company_id,
        sales_id: sales.id,
      });
    const avery = await createProspect("Avery", "Dermatology", harbor.id);
    const blake = await createProspect("Blake", "Cardiology", harbor.id);
    const casey = await createProspect("Casey", "Dermatology", northside.id);

    // Channel rows rather than record emails, which would look up a remote avatar.
    await insert("contact_channels", [
      { company_id: harbor.id, kind: "phone", value: "+1 555 010 0100" },
    ]);
    await insert("contact_channels", [
      {
        contact_id: avery.id,
        kind: "email",
        value: `avery-${marker}@example.invalid`,
      },
      {
        contact_id: casey.id,
        kind: "email",
        value: `casey-${marker}@example.invalid`,
      },
    ]);
    await insert("contact_restrictions", {
      contact_id: casey.id,
      source: "manual",
      reason_code: "requested",
    });
    await addToCohort(avery.id, marker);
    await addToCohort(blake.id, marker);

    await page.goto("/");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("link", { name: "Contacts" })).toBeVisible();

    await cb({ salesId: sales.id, marker, harbor: harborName });
  },
});

const openOwnProspects = async (page: Page, { salesId }: Workspace) => {
  const filter = encodeURIComponent(JSON.stringify({ sales_id: salesId }));
  await page.goto(`/#/contacts?filter=${filter}`);
};

const prospectRow = (page: Page, name: ProspectName, { marker }: Workspace) =>
  page.getByRole("link", { name: `${name} Prospect-${marker}` });

const expectProspects = async (
  page: Page,
  names: ProspectName[],
  workspace: Workspace,
) => {
  const count = names.length;
  await expect(
    page.getByText(`${count} ${count === 1 ? "prospect" : "prospects"}`, {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: `Prospect-${workspace.marker}` }),
  ).toHaveCount(count);
  for (const name of names) {
    await expect(prospectRow(page, name, workspace)).toBeVisible();
  }
};

interface Scenario {
  title: string;
  select?: (page: Page, workspace: Workspace) => Promise<void>;
  all: ProspectName[];
  priority: ProspectName[];
}

const SCENARIOS: Scenario[] = [
  {
    title: "no filter",
    all: ["Avery", "Blake", "Casey"],
    priority: ["Avery", "Blake"],
  },
  {
    title: "practice",
    select: async (page, { harbor }) => {
      await page.getByRole("combobox", { name: "Practice" }).click();
      await page.getByRole("option", { name: harbor }).click();
    },
    all: ["Avery", "Blake"],
    priority: ["Avery", "Blake"],
  },
  {
    title: "specialty",
    select: (page) =>
      page.getByRole("textbox", { name: "Specialty" }).fill("Dermatology"),
    all: ["Avery", "Casey"],
    priority: ["Avery"],
  },
  {
    title: "contactable",
    select: (page) =>
      page.getByRole("button", { name: "Contactable", exact: true }).click(),
    all: ["Avery", "Blake"],
    priority: ["Avery", "Blake"],
  },
  {
    title: "not contactable",
    select: (page) =>
      page.getByRole("button", { name: "Not contactable" }).click(),
    all: ["Casey"],
    priority: [],
  },
];

test("switches All and Priority and filters by practice, specialty and contactability with matching counts", async ({
  page,
  workspace,
}) => {
  test.slow();
  const all = page.getByRole("button", { name: "All", exact: true });
  const priority = page.getByRole("button", { name: "Priority", exact: true });

  for (const viewport of VIEWPORTS) {
    await page.setViewportSize(viewport);
    for (const scenario of SCENARIOS) {
      await test.step(`${scenario.title} at ${viewport.width}px`, async () => {
        await openOwnProspects(page, workspace);
        await expectProspects(page, SCENARIOS[0].all, workspace);

        if (scenario.select) {
          const isMobile = viewport.width < 768;
          if (isMobile) {
            await page.getByRole("button", { name: "Add filter" }).click();
          }
          await scenario.select(page, workspace);
          if (isMobile) {
            await page.getByRole("button", { name: "Confirm" }).click();
          }
        }
        await expectProspects(page, scenario.all, workspace);

        await priority.click();
        await expect(priority).toHaveAttribute("aria-pressed", "true");
        await expectProspects(page, scenario.priority, workspace);

        await all.click();
        await expect(all).toHaveAttribute("aria-pressed", "true");
        await expectProspects(page, scenario.all, workspace);
      });
    }
  }
});

test("shows direct, shared and blocked status distinctly", async ({
  page,
  workspace,
}) => {
  const statuses = [
    ["Avery", "Direct"],
    ["Blake", "Shared"],
    ["Casey", "Blocked"],
  ] as const;

  for (const viewport of VIEWPORTS) {
    await page.setViewportSize(viewport);
    await openOwnProspects(page, workspace);

    for (const [name, status] of statuses) {
      const row = prospectRow(page, name, workspace);
      await expect(row.getByText(/^(Direct|Shared|Blocked)$/)).toHaveText(
        status,
      );
    }
  }
});
