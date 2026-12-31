import type { Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { format } from "date-fns";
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
    .select(
      "id, name, stage, company_id, contact_ids, fee_percent, term_months, amount",
    )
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
    await expect(
      page.getByRole("link", { name: "Contacts", exact: true }),
    ).toBeVisible();

    await cb({ marker, harbor, harborId, salesId, doctors });
  },
});

const PHONE_BREAKPOINT = 768;

const isPhone = (page: Page) => page.viewportSize()!.width < PHONE_BREAKPOINT;

const stageColumn = (page: Page, stage: string) =>
  page.getByRole("region", { name: stage, exact: true });

const stageButton = (page: Page, stage: string) =>
  page
    .getByRole("group", { name: "Stage", exact: true })
    .getByRole("button", { name: new RegExp(`^${stage} \\d+$`) });

const expectStageCount = (page: Page, stage: string, count: number) =>
  isPhone(page)
    ? expect(stageButton(page, stage)).toHaveText(`${stage} ${count}`)
    : expect(stageColumn(page, stage)).toContainText(
        count === 1 ? "1 deal" : `${count} deals`,
      );

const revealDealCard = async (page: Page, stage: string, dealName: string) => {
  const name = new RegExp(`^${dealName}`);
  if (!isPhone(page)) {
    return stageColumn(page, stage).getByRole("button", { name });
  }
  await stageButton(page, stage).click();
  await expect(stageButton(page, stage)).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  return page.getByRole("main").getByRole("link", { name });
};

const dealSheet = (page: Page, dealName: string) =>
  page.getByRole("dialog", { name: dealName, exact: true });

const participantsOf = (page: Page) =>
  page.getByRole("dialog").getByRole("region", { name: "Participants" });

const addParticipant = async (
  page: Page,
  name: DoctorName,
  { marker }: Practice,
) => {
  await participantsOf(page)
    .getByRole("button", { name: "Add", exact: true })
    .click();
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
  await expect(participants.getByRole("link")).toHaveCount(names.length);
  for (const name of names) {
    await expect(
      participants.getByRole("link", { name: `${name} Doctor-${marker}` }),
    ).toHaveAttribute("href", `#/contacts/${doctors[name]}/show`);
  }
};

const chooseTerm = async (page: Page, term: string) => {
  await page.getByRole("combobox", { name: "Term" }).click();
  await page.getByRole("option", { name: term, exact: true }).click();
};

const openDeal = async (page: Page, dealId: number, dealName: string) => {
  await page.goto(`/#/deals/${dealId}/show`);
  await expect(dealSheet(page, dealName)).toBeVisible();
  await expect(participantsOf(page)).toBeVisible();
};

const closeDeal = async (page: Page, dealName: string) => {
  const sheet = dealSheet(page, dealName);
  await sheet.getByRole("button", { name: "Close deal" }).click();
  await expect(sheet).toBeHidden();
};

const openDealForm = async (page: Page, { harbor, harborId }: Practice) => {
  const form = page.getByRole("dialog");
  if (isPhone(page)) {
    await page.goto(`/#/companies/${harborId}/show`);
    await page.getByRole("link", { name: "New deal" }).click();
    return form;
  }
  await page.getByRole("link", { name: "New deal" }).click();
  await form.getByRole("combobox", { name: "Company" }).click();
  await page.getByRole("option", { name: harbor }).click();
  return form;
};

const startDiscussionFromList = async (page: Page, dealName: string) => {
  const card = await revealDealCard(page, "Initial", dealName);
  if (isPhone(page)) {
    await card.click();
    const sheet = dealSheet(page, dealName);
    await sheet.getByRole("button", { name: "Move to In discussion" }).click();
    await expect(sheet.getByRole("button", { name: "Mark won" })).toBeVisible();
    await closeDeal(page, dealName);
    await expect(page).toHaveURL(/#\/deals\?stage=initial$/);
    return;
  }
  await card.focus();
  await page.keyboard.press("Space");
  await expect(page.getByText(/You have lifted an item/)).toBeAttached();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByText(/You have moved the item from/)).toBeAttached();
  await page.keyboard.press("Space");
};

test("links two doctors into one agreement and keeps an independent one", async ({
  page,
  practice,
}) => {
  test.slow();
  const { marker, harbor, harborId, doctors } = practice;
  const caseyDealName = `Casey agreement ${marker}`;
  const groupDealId = await logInterest(doctors.Avery);
  const blakeDealId = await logInterest(doctors.Blake);
  expect(blakeDealId).not.toBe(groupDealId);

  await page.goto("/#/deals");
  await expectStageCount(page, "Initial", 2);

  await openDeal(page, groupDealId, harbor);
  await expectParticipants(page, ["Avery"], practice);
  await addParticipant(page, "Blake", practice);
  await expectParticipants(page, ["Avery", "Blake"], practice);
  await closeDeal(page, harbor);
  await expectStageCount(page, "Initial", 1);
  await expect(await revealDealCard(page, "Initial", harbor)).toHaveCount(1);

  const form = await openDealForm(page, practice);
  await form.getByRole("textbox", { name: "Name" }).fill(caseyDealName);
  await form.getByLabel("Fee, % of wins").fill("15");
  await chooseTerm(page, "1 year");
  await expect(form.getByLabel(/estimate|budget|amount/i)).toHaveCount(0);
  await expect(form).not.toContainText("$");
  const contactInput = form
    .getByRole("group")
    .filter({ has: page.getByText("Contacts", { exact: true }) })
    .getByPlaceholder("Search");
  await contactInput.click();
  await contactInput.fill("Casey");
  await page.getByRole("option", { name: `Casey Doctor-${marker}` }).click();
  await form.getByRole("button", { name: "Save", exact: true }).click();
  await expect(form).toBeHidden();
  await expectStageCount(page, "Initial", 2);

  await startDiscussionFromList(page, harbor);
  await expect(await revealDealCard(page, "In discussion", harbor)).toHaveCount(
    1,
  );
  await expect
    .poll(async () => (await readDeals()).map(({ stage }) => stage).sort())
    .toEqual(["in-discussion", "initial"]);

  await page.reload();

  await expect(await revealDealCard(page, "In discussion", harbor)).toHaveCount(
    1,
  );
  await expect(
    await revealDealCard(page, "Initial", caseyDealName),
  ).toHaveCount(1);
  await expectStageCount(page, "In discussion", 1);
  await expectStageCount(page, "Initial", 1);
  await (await revealDealCard(page, "In discussion", harbor)).click();
  await expect(dealSheet(page, harbor)).toBeVisible();
  await expectParticipants(page, ["Avery", "Blake"], practice);
  await closeDeal(page, harbor);
  await (await revealDealCard(page, "Initial", caseyDealName)).click();
  await expect(dealSheet(page, `Casey agreement ${marker}`)).toBeVisible();
  await expectParticipants(page, ["Casey"], practice);
  await page.getByRole("link", { name: "Edit", exact: true }).click();
  const editForm = page.getByRole("dialog", { name: "Edit deal" });
  await expect(editForm).toBeVisible();
  await page.reload();
  await expect(editForm.getByLabel("Fee, % of wins")).toHaveValue("15");
  await expect(editForm.getByLabel("Term", { exact: true })).toHaveText(
    "1 year",
  );

  const deals = await readDeals();
  expect(deals).toEqual([
    {
      id: groupDealId,
      name: harbor,
      stage: "in-discussion",
      company_id: harborId,
      contact_ids: [doctors.Avery, doctors.Blake],
      fee_percent: null,
      term_months: null,
      amount: null,
    },
    {
      id: expect.any(Number),
      name: caseyDealName,
      stage: "initial",
      company_id: harborId,
      contact_ids: [doctors.Casey],
      fee_percent: 15,
      term_months: 12,
      amount: null,
    },
  ]);
  expect(deals.map(({ id }) => id)).not.toContain(blakeDealId);
});

test("keeps the stored amount of an old deal when its fee and term change", async ({
  page,
  practice,
}) => {
  const { harbor, doctors } = practice;
  const dealId = await logInterest(doctors.Avery);
  const { error } = await adminSupabase
    .from("deals")
    .update({ amount: 64000 })
    .eq("id", dealId);
  expect(error).toBeNull();

  await openDeal(page, dealId, harbor);
  await page.getByRole("link", { name: "Edit", exact: true }).click();
  const form = page.getByRole("dialog", { name: "Edit deal" });
  await expect(form.getByLabel("Name", { exact: true })).toHaveValue(harbor);
  await form.getByLabel("Fee, % of wins").fill("18");
  await chooseTerm(page, "2 years");
  await form.getByRole("button", { name: "Save", exact: true }).click();
  await expect(form).toBeHidden();

  expect(await readDeals()).toMatchObject([
    { id: dealId, fee_percent: 18, term_months: 24, amount: 64000 },
  ]);
});

test("refuses to guess between two open deals", async ({ page, practice }) => {
  const { harbor, harborId, salesId, doctors } = practice;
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

  await openDeal(page, averyDealId, harbor);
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
  await expect(
    isPhone(page) ? stageButton(page, "Initial") : stageColumn(page, "Initial"),
  ).toHaveCount(0);
  expect(await readDeals()).toEqual([]);
});

type DealAction =
  "Mark won" | "Mark lost" | "Mark onboarded" | "Record first use";

const actionForm = (page: Page, action: DealAction) =>
  page.getByRole("dialog", { name: action });

const expectField = (page: Page, name: string, value: string) =>
  expect(page.getByRole("group", { name, exact: true })).toContainText(value);

const progressStep = (page: Page, name: string) =>
  page
    .getByRole("group", { name: "Agreement progress" })
    .getByRole("listitem")
    .filter({ hasText: name });

const expectStep = (page: Page, name: string, date: string) =>
  expect(progressStep(page, name)).toHaveText(
    new RegExp(`^${name}\\s*${date}`),
  );

const expectUndatedStep = (page: Page, name: string) =>
  expect(progressStep(page, name)).toHaveText(name);

const recordDate = async (
  page: Page,
  action: DealAction,
  label: string,
  date: string,
) => {
  await page.getByRole("button", { name: action }).click();
  await actionForm(page, action).getByLabel(label).fill(date);
  await actionForm(page, action).getByRole("button", { name: "Save" }).click();
  await expect(actionForm(page, action)).toBeHidden();
};

const readOutcome = async (dealId: number) => {
  const { data, error } = await adminSupabase
    .from("deals")
    .select(
      "stage, signed_on, signature_evidence, lost_reason, onboarded_on, first_used_on",
    )
    .eq("id", dealId)
    .single();
  if (error) throw new Error(`Failed to read deal: ${error.message}`);
  return data;
};

const startDiscussion = async (dealId: number) => {
  const { error } = await adminSupabase.rpc("move_deal_stage", {
    p_deal_id: dealId,
    p_expected_stage: "initial",
    p_stage: "in-discussion",
  });
  if (error) throw new Error(`Failed to move deal: ${error.message}`);
};

const winWithoutEvidence = async (dealId: number, { marker }: Practice) => {
  const operator = createClient(
    process.env.VITE_SUPABASE_URL ?? "http://127.0.0.1:54341",
    process.env.VITE_SB_PUBLISHABLE_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } },
  );
  const { error: signInError } = await operator.auth.signInWithPassword({
    email: `operator-${marker}@example.invalid`,
    password: PASSWORD,
  });
  if (signInError) throw signInError;
  const { error } = await operator.rpc("move_deal_stage", {
    p_deal_id: dealId,
    p_expected_stage: "in-discussion",
    p_stage: "won",
  });
  return error;
};

const openTaskForm = async (page: Page) => {
  const addTask = page
    .locator('[data-region="header"]')
    .getByRole("button", { name: "Add follow-up" });
  const create = page.getByRole("button", { name: "Create" });
  await expect(addTask.or(create)).toBeVisible();
  if (await addTask.isVisible()) return addTask.click();
  await create.click();
  await page.getByRole("menuitem", { name: "Task" }).click();
};

const OPEN_OUTCOME = {
  stage: "in-discussion",
  signed_on: null,
  signature_evidence: null,
  lost_reason: null,
  onboarded_on: null,
  first_used_on: null,
};

test("refuses an unsigned win and keeps signed Won and Lost after reload", async ({
  page,
  practice,
}) => {
  test.slow();
  const { harbor } = practice;
  const taskTypes = [
    { value: "none", label: "None" },
    { value: "site-visit", label: "Site visit" },
  ];
  const { error: configurationError } = await adminSupabase
    .from("configuration")
    .upsert({ id: 1, config: { taskTypes } });
  expect(configurationError).toBeNull();
  const wonDealId = await logInterest(practice.doctors.Avery);
  const lostDealId = await logInterest(practice.doctors.Casey);
  await startDiscussion(lostDealId);

  await openDeal(page, wonDealId, harbor);
  await page.getByRole("button", { name: "Move to In discussion" }).click();
  await page.getByRole("button", { name: "Mark won" }).click();
  const winForm = actionForm(page, "Mark won");
  const submitWin = winForm.getByRole("button", { name: "Mark won" });
  const signatureDate = winForm.getByLabel("Signature date");
  await expect(signatureDate).toHaveValue(format(new Date(), "MMM d, yyyy"));
  await submitWin.click();
  await expect(winForm.getByText("Required")).toHaveCount(1);
  await signatureDate.fill("");
  await expect(winForm.getByText("Required")).toHaveCount(2);
  expect(await winWithoutEvidence(wonDealId, practice)).toMatchObject({
    hint: "crm_deal_close_evidence",
  });
  expect(await readOutcome(wonDealId)).toEqual(OPEN_OUTCOME);

  await signatureDate.fill("Jan 15, 2026");
  await winForm
    .getByLabel("Signature evidence")
    .fill("Countersigned agreement on file");
  await submitWin.click();
  await expect(winForm).toBeHidden();
  await openDeal(page, lostDealId, harbor);
  await page.getByRole("button", { name: "Mark lost" }).click();
  await actionForm(page, "Mark lost")
    .getByRole("button", { name: "Mark lost" })
    .click();
  await expect(actionForm(page, "Mark lost")).toContainText("Required");
  await actionForm(page, "Mark lost")
    .getByLabel("Lost reason")
    .fill("Chose another vendor");
  await actionForm(page, "Mark lost")
    .getByRole("button", { name: "Mark lost" })
    .click();
  await expect(actionForm(page, "Mark lost")).toBeHidden();

  await page.reload();
  await expectField(page, "Lost reason", "Chose another vendor");
  await openDeal(page, wonDealId, harbor);
  await page.reload();
  await expectStep(page, "Won", "Jan 15");
  await expectField(
    page,
    "Signature evidence",
    "Countersigned agreement on file",
  );
  await expectUndatedStep(page, "Onboarded");
  const recordFirstUse = page.getByRole("button", { name: "Record first use" });
  await expect(recordFirstUse).toBeHidden();

  await recordDate(page, "Mark onboarded", "Onboarded on", "2026-02-10");
  await expectStep(page, "Onboarded", "Feb 10");
  await expectUndatedStep(page, "First use");
  await expect(recordFirstUse).toBeVisible();
  expect(await readOutcome(wonDealId)).toMatchObject({
    stage: "won",
    onboarded_on: "2026-02-10",
    first_used_on: null,
  });
  await recordDate(page, "Record first use", "First used on", "2026-03-05");
  await expectStep(page, "Onboarded", "Feb 10");
  await expectStep(page, "First use", "Mar 5");
  await expect(recordFirstUse).toBeHidden();
  await closeDeal(page, harbor);
  await expectStageCount(page, "Won", 1);
  await expectStageCount(page, "Lost", 1);

  expect(await readOutcome(wonDealId)).toEqual({
    stage: "won",
    signed_on: "2026-01-15",
    signature_evidence: "Countersigned agreement on file",
    lost_reason: null,
    onboarded_on: "2026-02-10",
    first_used_on: "2026-03-05",
  });
  expect(await readOutcome(lostDealId)).toEqual({
    ...OPEN_OUTCOME,
    stage: "lost",
    lost_reason: "Chose another vendor",
  });

  await page.goto(`/#/contacts/${practice.doctors.Avery}/show`);
  await openTaskForm(page);
  await page.getByRole("combobox", { name: "Type" }).click();
  await expect(page.getByRole("option", { name: "Site visit" })).toBeVisible();
  const { data: configuration } = await adminSupabase
    .from("configuration")
    .select("config")
    .single();
  expect(configuration?.config.taskTypes).toEqual(taskTypes);
});

const ESTIMATE_LABELS = [
  "Cases a month",
  "Expected win rate, %",
  "Average award, $",
  "Fee, % of wins",
];

const estimateDialog = (page: Page) =>
  page.getByRole("dialog", { name: "Estimated fees" });

const typeEstimate = async (page: Page, numbers: string[]) => {
  await page.getByRole("button", { name: /^(Add|Edit) estimate$/ }).click();
  for (const [index, number] of numbers.entries()) {
    await estimateDialog(page).getByLabel(ESTIMATE_LABELS[index]).fill(number);
  }
};

const readEstimate = async (dealId: number) => {
  const { data, error } = await adminSupabase
    .from("deals")
    .select(
      "cases_per_month, win_rate_percent, average_award, fee_percent, amount",
    )
    .eq("id", dealId)
    .single();
  if (error) throw new Error(`Failed to read estimate: ${error.message}`);
  return Object.values(data);
};

const SAVED_ESTIMATES = [
  { numbers: ["1", "50", "25", "1"], amount: 2, shown: "$2" },
  { numbers: ["10", "25", "2,333", "5"], amount: 3500, shown: "$4K" },
  { numbers: ["60", "70", "1,200", "15"], amount: 90720, shown: "$91K" },
];

test("shows the estimate it is about to save, then the same one after reload", async ({
  page,
  practice,
}) => {
  test.slow();
  const { harbor } = practice;
  const dealId = await logInterest(practice.doctors.Avery);
  await openDeal(page, dealId, harbor);
  const sheet = dealSheet(page, harbor);

  for (const { numbers, amount, shown } of SAVED_ESTIMATES) {
    await typeEstimate(page, numbers);
    await expect(estimateDialog(page).getByRole("status")).toHaveText(
      `About ${shown} a year`,
    );
    await estimateDialog(page)
      .getByRole("button", { name: "Save estimate" })
      .click();
    await expect(estimateDialog(page)).toBeHidden();
    await expect(sheet.getByText(`About ${shown} a year`)).toBeVisible();
    expect(await readEstimate(dealId)).toEqual([
      ...numbers.map((number) => Number(number.replace(",", ""))),
      amount,
    ]);
  }

  await page.reload();
  await expect(sheet.getByText("About $91K a year")).toBeVisible();
  await expect(sheet.getByText("15% of wins")).toBeVisible();
  await closeDeal(page, harbor);
  await expect(await revealDealCard(page, "Initial", harbor)).toContainText(
    "Est. $91K a year",
  );
});

test("removes the estimate only after asking once", async ({
  page,
  practice,
}) => {
  const { harbor } = practice;
  const dealId = await logInterest(practice.doctors.Avery);
  const { error } = await adminSupabase
    .from("deals")
    .update({ amount: 48000, fee_percent: 15 })
    .eq("id", dealId);
  expect(error).toBeNull();
  await openDeal(page, dealId, harbor);
  const sheet = dealSheet(page, harbor);
  await expect(sheet.getByText("About $48K a year")).toBeVisible();

  await typeEstimate(page, ["", "", "", ""]);
  await estimateDialog(page)
    .getByRole("button", { name: "Save estimate" })
    .click();
  await expect(estimateDialog(page).getByRole("alert")).toContainText(
    "Remove the yearly estimate?",
  );
  expect((await readEstimate(dealId)).at(-1)).toBe(48000);
  await estimateDialog(page)
    .getByRole("button", { name: "Remove estimate" })
    .click();
  await expect(estimateDialog(page)).toBeHidden();

  await page.reload();
  await expect(
    sheet.getByRole("button", { name: "Add estimate" }),
  ).toBeVisible();
  expect(await readEstimate(dealId)).toEqual([null, null, null, null, null]);
});
