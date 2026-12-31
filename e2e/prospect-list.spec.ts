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

const CASEY_PHONE = "+1 555 010 0199";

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
      phone_jsonb: { number: string; type: "Work" }[] = [],
    ) =>
      createContact({
        phone_jsonb,
        first_name,
        last_name: `Prospect-${marker}`,
        title,
        company_id,
        sales_id: sales.id,
      });
    const avery = await createProspect("Avery", "Dermatology", harbor.id);
    const blake = await createProspect("Blake", "Cardiology", harbor.id);
    const casey = await createProspect("Casey", "Dermatology", northside.id, [
      { number: CASEY_PHONE, type: "Work" },
    ]);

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
    await expect(
      page.getByRole("link", { name: "Contacts", exact: true }),
    ).toBeVisible();

    await cb({ salesId: sales.id, marker, harbor: harborName });
  },
});

const openOwnProspects = async (page: Page, { salesId }: Workspace) => {
  const filter = encodeURIComponent(JSON.stringify({ sales_id: salesId }));
  await page.goto(`/#/contacts?filter=${filter}`);
};

const prospectRow = (page: Page, name: ProspectName, { marker }: Workspace) =>
  page.getByRole("link", { name: `${name} Prospect-${marker}` });

const tableRow = (page: Page, name: ProspectName, { marker }: Workspace) =>
  page.getByRole("row", { name: `${name} Prospect-${marker}` });

const countRows = async (table: "contacts" | "companies") => {
  const { count, error } = await adminSupabase
    .from(table)
    .select("id", { count: "exact", head: true });
  if (error) throw new Error(`Failed to count ${table}: ${error.message}`);
  return count!;
};

const expectFilteredCount = async (page: Page, count: number) => {
  const label = isMobile(page)
    ? `${count} ${count === 1 ? "prospect" : "prospects"}`
    : `${count} of ${await countRows("contacts")} people`;
  await expect(page.getByText(label, { exact: true })).toBeVisible();
};

const expectProspects = async (
  page: Page,
  names: ProspectName[],
  workspace: Workspace,
) => {
  const count = names.length;
  await expectFilteredCount(page, count);
  await expect(
    page.getByRole("link", { name: `Prospect-${workspace.marker}` }),
  ).toHaveCount(count);
  for (const name of names) {
    await expect(prospectRow(page, name, workspace)).toBeVisible();
  }
};

const isMobile = (page: Page) => page.viewportSize()!.width < 768;

const setFilter = async (page: Page, select: () => Promise<void>) => {
  if (isMobile(page)) {
    await page.getByRole("button", { name: "Add filter" }).click();
  }
  await select();
  if (isMobile(page)) {
    await page.getByRole("button", { name: "Confirm" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  }
};

const sideMenu = (page: Page) =>
  page.getByRole("region", { name: "Contacts tools" });

const fillSpecialty = (page: Page, specialty: string) =>
  page.getByRole("textbox", { name: "Specialty" }).fill(specialty);

const pickInSideMenu = async (page: Page, filter: string, option: string) => {
  await sideMenu(page)
    .getByRole("button", { name: filter, exact: true })
    .click();
  await page.getByPlaceholder("Search", { exact: true }).fill(option);
  await page.getByRole("option", { name: option, exact: true }).click();
};

const selectSpecialty = (page: Page, specialty: string) =>
  isMobile(page)
    ? fillSpecialty(page, specialty)
    : pickInSideMenu(page, "Specialty", specialty);

const outreachLinks = (page: Page) =>
  page.locator('a[href^="mailto:"], a[href^="tel:"]');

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
      if (!isMobile(page)) return pickInSideMenu(page, "Practice", harbor);
      await page.getByRole("combobox", { name: "Practice" }).click();
      await page.getByRole("option", { name: harbor }).click();
    },
    all: ["Avery", "Blake"],
    priority: ["Avery", "Blake"],
  },
  {
    title: "specialty",
    select: (page) => selectSpecialty(page, "Dermatology"),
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

        const { select } = scenario;
        if (select) await setFilter(page, () => select(page, workspace));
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

test("keeps the filters in the side menu, where Clear counts and removes them", async ({
  page,
  workspace,
}) => {
  const search = encodeURIComponent(JSON.stringify({ q: workspace.marker }));
  const main = page.getByRole("main");
  const contactable = { name: "Contactable", exact: true };
  const clear = sideMenu(page).getByRole("button", { name: "Clear 1 filter" });
  await page.setViewportSize(VIEWPORTS[0]);
  await page.goto(`/#/contacts?filter=${search}`);
  await expectProspects(page, ["Avery", "Blake", "Casey"], workspace);

  await sideMenu(page).getByRole("button", contactable).click();

  await expectProspects(page, ["Avery", "Blake"], workspace);
  await expect(clear).toHaveText("Clear 1");
  await expect(main.getByRole("button", { name: /^Sort by/ })).toBeVisible();
  await expect(main.getByRole("button", contactable)).toHaveCount(0);
  await expect(main.getByRole("combobox", { name: "Practice" })).toHaveCount(0);
  await expect(main.getByRole("textbox", { name: "Specialty" })).toHaveCount(0);

  await clear.click();

  await expectProspects(page, ["Avery", "Blake", "Casey"], workspace);
  await expect(clear).toBeHidden();
  await expect(main.getByPlaceholder("Search contacts")).toHaveValue(
    workspace.marker,
  );
});

test("shows the reach of each contact and the count of the filter sheet on a phone", async ({
  page,
  workspace,
}) => {
  await page.setViewportSize(VIEWPORTS[1]);
  await openOwnProspects(page, workspace);

  for (const [name, reach] of [
    ["Avery", "Direct"],
    ["Blake", "Shared office"],
    ["Casey", "Do not contact"],
  ] as const) {
    const row = prospectRow(page, name, workspace);
    await expect(
      row.getByText(/^(Direct|Shared office|Do not contact)$/),
    ).toHaveText(reach);
  }

  const filterButton = page.getByRole("button", { name: "Add filter" });
  await filterButton.click();
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByText("3 prospects", { exact: true })).toBeVisible();
  await sheet.getByRole("button", { name: "Not contactable" }).click();
  await expect(sheet.getByText("1 prospect", { exact: true })).toBeVisible();
  await sheet.getByRole("button", { name: "Confirm" }).click();
  await expect(sheet).toBeHidden();

  await expectProspects(page, ["Casey"], workspace);
  await expect(filterButton).toHaveAccessibleDescription("2 applied");
});

test("shows the reach and next step of each contact in the table", async ({
  page,
  workspace,
}) => {
  await page.setViewportSize(VIEWPORTS[0]);
  await openOwnProspects(page, workspace);

  for (const [name, reach, nextStep, href] of [
    [
      "Avery",
      "Direct",
      "Email",
      `mailto:avery-${workspace.marker}@example.invalid`,
    ],
    ["Blake", "Shared office", "Call", "tel:+15550100100"],
  ] as const) {
    const row = tableRow(page, name, workspace);
    await expect(row.getByRole("cell", { name: reach })).toBeVisible();
    await expect(
      row.getByRole("link", { name: nextStep, exact: true }),
    ).toHaveAttribute("href", href);
  }
  const casey = tableRow(page, "Casey", workspace);
  await expect(
    casey.getByRole("cell", { name: "Do not contact" }),
  ).toBeVisible();
  await expect(casey.getByRole("cell", { name: "Unavailable" })).toBeVisible();
  await expect(
    casey.locator('a[href^="mailto:"], a[href^="tel:"]'),
  ).toHaveCount(0);
});

test("opens a contact from its whole row, in 64 px rows that fit the page", async ({
  page,
  workspace,
}) => {
  await page.setViewportSize(VIEWPORTS[0]);
  await openOwnProspects(page, workspace);
  await expectProspects(page, ["Avery", "Blake", "Casey"], workspace);

  for (const name of ["Avery", "Blake", "Casey"] as const) {
    const box = await tableRow(page, name, workspace).boundingBox();
    expect(box?.height).toBe(64);
  }
  const { scrollWidth, clientWidth } = await page
    .getByRole("table", { name: "Contacts" })
    .evaluate(({ scrollWidth, clientWidth }) => ({ scrollWidth, clientWidth }));
  expect(scrollWidth).toBeLessThanOrEqual(clientWidth);

  await tableRow(page, "Casey", workspace)
    .getByRole("cell", { name: "Do not contact" })
    .click();

  await expect(page).toHaveURL(/\/contacts\/\d+\/show/);
  await expect(
    page.getByRole("heading", { name: `Prospect-${workspace.marker}` }).first(),
  ).toBeVisible();
});

for (const viewport of VIEWPORTS) {
  test.describe(`at ${viewport.width}px`, () => {
    test.use({ viewport });

    test("returns from a record to the same filtered list", async ({
      page,
      workspace,
    }) => {
      const priority = page.getByRole("button", {
        name: "Priority",
        exact: true,
      });
      const returnPaths = [
        () =>
          isMobile(page)
            ? page.getByRole("button", { name: "Back to contacts" }).click()
            : page
                .getByRole("navigation", { name: "Main" })
                .getByRole("link", { name: "Contacts" })
                .click(),
        () => page.goBack(),
      ];
      await openOwnProspects(page, workspace);
      await expectProspects(page, ["Avery", "Blake", "Casey"], workspace);
      await setFilter(page, () => selectSpecialty(page, "Dermatology"));
      await expectProspects(page, ["Avery", "Casey"], workspace);
      await priority.click();
      await expectProspects(page, ["Avery"], workspace);

      for (const goBackToList of returnPaths) {
        await prospectRow(page, "Avery", workspace).click();
        await expect(page).toHaveURL(/\/contacts\/\d+\/show/);
        await expect(
          page
            .getByRole("heading", { name: `Prospect-${workspace.marker}` })
            .first(),
        ).toBeVisible();
        await goBackToList();

        await expectProspects(page, ["Avery"], workspace);
        await expect(priority).toHaveAttribute("aria-pressed", "true");
        if (isMobile(page)) {
          await expect(
            page.getByRole("button", { name: "Dermatology" }),
          ).toBeVisible();
        } else {
          await expect(
            sideMenu(page).getByRole("button", {
              name: "Specialty: Dermatology",
            }),
          ).toBeVisible();
        }
      }
    });

    test("clears a search without results back to every prospect", async ({
      page,
      workspace,
    }) => {
      await openOwnProspects(page, workspace);
      await expectProspects(page, ["Avery", "Blake", "Casey"], workspace);
      if (isMobile(page)) {
        await setFilter(page, () => fillSpecialty(page, "No such specialty"));
      } else {
        await page.getByPlaceholder("Search contacts").fill("UnmatchedQuery");
      }
      const copy = isMobile(page)
        ? { title: "No contacts found", clear: "Clear search and filters" }
        : { title: "No contacts match these filters", clear: "Clear filters" };
      await expect(page.getByText(copy.title)).toBeVisible();
      await expectFilteredCount(page, 0);

      const clear = page.getByRole("button", { name: copy.clear });
      await clear.focus();
      await page.keyboard.press("Enter");

      await expect(clear).toBeHidden();
      const { data, error } = await adminSupabase
        .from("contacts")
        .select("first_name")
        .eq("last_name", `Prospect-${workspace.marker}`);
      expect(error).toBeNull();
      expect(data).toHaveLength(3);
      for (const { first_name } of data!) {
        await expect(prospectRow(page, first_name, workspace)).toBeVisible();
      }
      const people = await countRows("contacts");
      if (isMobile(page)) {
        await expect(
          page.getByText(`${people} prospects`, { exact: true }),
        ).toBeVisible();
      } else {
        const companies = await countRows("companies");
        await expect(
          page.getByText(`${people} people at ${companies} companies`, {
            exact: true,
          }),
        ).toBeVisible();
        await expect(page.getByPlaceholder("Search contacts")).toHaveValue("");
      }
    });

    test("offers outreach to reachable prospects only", async ({
      page,
      workspace,
    }) => {
      await openOwnProspects(page, workspace);
      await expectProspects(page, ["Avery", "Blake", "Casey"], workspace);

      if (isMobile(page)) {
        await expect(outreachLinks(page)).toHaveCount(0);
      } else {
        await expect(outreachLinks(page)).toHaveCount(2);
        await expect(
          page.getByRole("link", { name: "Email", exact: true }),
        ).toHaveAttribute(
          "href",
          `mailto:avery-${workspace.marker}@example.invalid`,
        );
        await expect(
          page.getByRole("link", { name: "Call", exact: true }),
        ).toHaveAttribute("href", "tel:+15550100100");
      }

      await prospectRow(page, "Casey", workspace).click();
      await expect(page).toHaveURL(/\/contacts\/\d+\/show/);
      await expect(
        page.getByText(isMobile(page) ? "Do not contact" : "Not contactable", {
          exact: true,
        }),
      ).toBeVisible();
      if (isMobile(page)) {
        await page.getByRole("tab", { name: "Details" }).click();
      }
      await expect(page.getByText(CASEY_PHONE)).toBeVisible();
      await expect(outreachLinks(page)).toHaveCount(0);
    });
  });
}
