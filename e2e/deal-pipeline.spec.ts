import type { Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { expect, test as base } from "./fixtures";

const adminSupabase = createClient(
  process.env.VITE_SUPABASE_URL ?? "http://127.0.0.1:54341",
  process.env.SERVICE_ROLE_KEY!,
  { auth: { autoRefreshToken: false, persistSession: false } },
);

const PASSWORD = "synthetic-password";

type DoctorName = "Avery" | "Blake" | "Casey";

interface Practice {
  marker: string;
  harbor: string;
  harborId: number;
  salesId: number;
  doctors: Record<DoctorName, number>;
}

const logInterest = async (contactId: number): Promise<number> => {
  const { data, error } = await adminSupabase
    .rpc("log_crm_interest", {
      p_event: {
        source: "manual",
        source_event_id: `interest-${contactId}`,
        channel: "call",
        direction: "inbound",
        occurred_at: new Date().toISOString(),
        summary: "Asked for an agreement",
        contact_id: contactId,
        interest: "expressed",
      },
    })
    .single<{ deal_id: number }>();
  if (error) throw new Error(`Failed to log interest: ${error.message}`);
  return data.deal_id;
};

const readDeals = async () => {
  const { data, error } = await adminSupabase
    .from("deals")
    .select("id, name, stage, company_id, contact_ids")
    .order("id");
  if (error) throw new Error(`Failed to read deals: ${error.message}`);
  return data;
};

const test = base.extend<{ practice: Practice }>({
  practice: async ({ page, createSales, createCompany, createContact }, cb) => {
    const marker = crypto.randomUUID().slice(0, 8);
    const email = `operator-${marker}@example.invalid`;
    const { id: salesId } = await createSales({
      first_name: "Riley",
      last_name: "Operator",
      email,
      password: PASSWORD,
    });
    const harbor = `Harbor ${marker}`;
    const { id: harborId } = await createCompany({ name: harbor, salesId });
    const createDoctor = async (first_name: DoctorName): Promise<number> => {
      const { id } = await createContact({
        first_name,
        last_name: `Doctor-${marker}`,
        company_id: harborId,
        sales_id: salesId,
      });
      return id;
    };
    const doctors = {
      Avery: await createDoctor("Avery"),
      Blake: await createDoctor("Blake"),
      Casey: await createDoctor("Casey"),
    };

    await page.goto("/");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("link", { name: "Contacts" })).toBeVisible();

    await cb({ marker, harbor, harborId, salesId, doctors });
  },
});

const stageColumn = (page: Page, stage: string) =>
  page.getByRole("region", { name: stage, exact: true });

const dealCard = (page: Page, stage: string, participants: string) =>
  stageColumn(page, stage)
    .getByRole("button")
    .filter({ hasText: participants });

const participantsOf = (page: Page) =>
  page.getByRole("dialog").getByRole("region", { name: /^Participants/ });

const addParticipant = async (
  page: Page,
  name: DoctorName,
  { marker }: Practice,
) => {
  await participantsOf(page)
    .getByRole("combobox", { name: "Add someone from this practice" })
    .click();
  await page.getByRole("option", { name: `${name} Doctor-${marker}` }).click();
  await participantsOf(page)
    .getByRole("button", { name: "Add participant" })
    .click();
};

const expectParticipants = async (
  page: Page,
  names: DoctorName[],
  { marker, doctors }: Practice,
) => {
  const participants = participantsOf(page);
  await expect(
    participants.getByRole("heading", {
      name: `Participants (${names.length})`,
    }),
  ).toBeVisible();
  await expect(participants.getByRole("link")).toHaveCount(names.length);
  for (const name of names) {
    await expect(
      participants.getByRole("link", { name: `${name} Doctor-${marker}` }),
    ).toHaveAttribute("href", `#/contacts/${doctors[name]}/show`);
  }
};

const closeDialog = async (page: Page) => {
  await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
};

test("links two doctors into one agreement and keeps an independent one", async ({
  page,
  practice,
}) => {
  test.slow();
  const { marker, harbor, harborId, doctors } = practice;
  const groupDealId = await logInterest(doctors.Avery);
  const blakeDealId = await logInterest(doctors.Blake);
  expect(blakeDealId).not.toBe(groupDealId);

  await page.goto("/#/deals");
  await expect(stageColumn(page, "Initial")).toContainText("2 deals");

  await page.goto(`/#/deals/${groupDealId}/show`);
  await expectParticipants(page, ["Avery"], practice);
  await addParticipant(page, "Blake", practice);
  await expectParticipants(page, ["Avery", "Blake"], practice);
  await closeDialog(page);
  await expect(stageColumn(page, "Initial")).toContainText("1 deal");
  await expect(dealCard(page, "Initial", "2 participants")).toHaveCount(1);

  await page.getByRole("link", { name: "New Deal" }).click();
  const form = page.getByRole("dialog");
  await form
    .getByRole("textbox", { name: "Name" })
    .fill(`Casey agreement ${marker}`);
  await form.getByRole("combobox", { name: "Company" }).click();
  await page.getByRole("option", { name: harbor }).click();
  const contactInput = form.getByPlaceholder("Search").first();
  await contactInput.click();
  await contactInput.fill("Casey");
  await page.getByRole("option", { name: `Casey Doctor-${marker}` }).click();
  await form.getByRole("button", { name: "Save", exact: true }).click();
  await expect(form).toBeHidden();
  await expect(stageColumn(page, "Initial")).toContainText("2 deals");

  await dealCard(page, "Initial", "2 participants").focus();
  await page.keyboard.press("Space");
  await expect(page.getByText(/You have lifted an item/)).toBeAttached();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByText(/You have moved the item from/)).toBeAttached();
  await page.keyboard.press("Space");
  await expect(dealCard(page, "In discussion", "2 participants")).toHaveCount(
    1,
  );
  await expect
    .poll(async () => (await readDeals()).map(({ stage }) => stage).sort())
    .toEqual(["in-discussion", "initial"]);

  await page.reload();

  await expect(dealCard(page, "In discussion", "2 participants")).toHaveCount(
    1,
  );
  await expect(dealCard(page, "Initial", "1 participant")).toHaveCount(1);
  await expect(stageColumn(page, "In discussion")).toContainText("1 deal");
  await expect(stageColumn(page, "Initial")).toContainText("1 deal");
  await dealCard(page, "In discussion", "2 participants").click();
  await expectParticipants(page, ["Avery", "Blake"], practice);
  await closeDialog(page);
  await dealCard(page, "Initial", "1 participant").click();
  await expectParticipants(page, ["Casey"], practice);

  const deals = await readDeals();
  expect(deals).toEqual([
    {
      id: groupDealId,
      name: harbor,
      stage: "in-discussion",
      company_id: harborId,
      contact_ids: [doctors.Avery, doctors.Blake],
    },
    {
      id: expect.any(Number),
      name: `Casey agreement ${marker}`,
      stage: "initial",
      company_id: harborId,
      contact_ids: [doctors.Casey],
    },
  ]);
  expect(deals.map(({ id }) => id)).not.toContain(blakeDealId);
});

test("refuses to guess between two open deals", async ({ page, practice }) => {
  const { harborId, salesId, doctors } = practice;
  const averyDealId = await logInterest(doctors.Avery);
  const { error } = await adminSupabase.from("deals").insert(
    ["First", "Second"].map((name) => ({
      name: `${name} Blake deal`,
      stage: "initial",
      company_id: harborId,
      contact_ids: [doctors.Blake],
      sales_id: salesId,
      index: 0,
    })),
  );
  expect(error).toBeNull();
  const dealsBefore = await readDeals();
  expect(dealsBefore).toHaveLength(3);

  await page.goto(`/#/deals/${averyDealId}/show`);
  await addParticipant(page, "Blake", practice);

  await expect(participantsOf(page).getByRole("alert")).toContainText(
    "this contact has several open deals for this practice",
  );
  await expectParticipants(page, ["Avery"], practice);
  expect(await readDeals()).toEqual(dealsBefore);
});

test("shows the empty board when there are no deals", async ({
  page,
  // The board only offers to create a deal once a contact exists.
  practice: _practice,
}) => {
  await page.goto("/#/deals");

  await expect(page.getByText("No deals found")).toBeVisible();
  await expect(page.getByRole("link", { name: "Create deal" })).toBeVisible();
  await expect(stageColumn(page, "Initial")).toHaveCount(0);
  expect(await readDeals()).toEqual([]);
});
