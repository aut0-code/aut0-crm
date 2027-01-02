import type { Locator, Page } from "@playwright/test";
import { addDays, format, isSameDay } from "date-fns";
import { adminSupabase, expect, test } from "./fixtures";

const OPERATOR = { email: "olive@example.invalid", password: "password" };
const SUMMARY = "Confirmed the walkthrough for Wednesday";
const PATIENT_TEXTS = [
  "Patient name Pat Sample, date of birth 01/02/1990",
  "Patient Pat Sample, born 01/02/1990",
  "Patient Pat Sample (01/02/2001)",
  "Patient Pat Sample (01/02/2025)",
  "Patient Pat Sample (01/02/2026)",
  "Patient Pat Sample D.O.B. 01/02/2001",
  "Patient Pat Weeks (01/02/2026)",
  "Patient Pat Billings (01/02/2026)",
];

const readEvents = async (contactId: number) => {
  const { data, error } = await adminSupabase
    .from("crm_activity_events")
    .select("channel, direction, outcome, summary, occurred_at")
    .eq("contact_id", contactId);
  if (error) throw error;
  return data;
};

const readTasks = async (contactId: number) => {
  const { data, error } = await adminSupabase
    .from("tasks")
    .select("text, type, due_date, sales_id")
    .eq("contact_id", contactId);
  if (error) throw error;
  return data;
};

const readLastSeen = async (contactId: number) => {
  const { data, error } = await adminSupabase
    .from("contacts")
    .select("last_seen")
    .eq("id", contactId)
    .single();
  if (error) throw error;
  return data.last_seen;
};

const signIn = async (page: Page) => {
  await page.goto("/");
  await page.getByLabel("Email").fill(OPERATOR.email);
  await page.getByLabel("Password").fill(OPERATOR.password);
  const submit = page.getByRole("button", { name: "Sign in" });
  await submit.click();
  await expect(submit).toBeHidden();
};

const choose = async (
  page: Page,
  composer: Locator,
  field: string,
  option: string,
) => {
  await composer.getByRole("combobox", { name: field }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
};

test.describe("logging activity from the contact page", () => {
  test.skip(
    ({ isMobile }) => isMobile,
    "the phone contact page has no composer",
  );
  test.use({ viewport: { width: 1280, height: 800 } });

  let contactId: number;
  let operatorId: number;

  test.beforeEach(async ({ page, createSales, createContact }) => {
    const { id: salesId } = await createSales({
      first_name: "Olive",
      last_name: "Operator",
      ...OPERATOR,
    });
    const contact = await createContact({
      first_name: "Avery",
      last_name: "Activity",
      sales_id: salesId,
      notes: [{ text: "Synthetic note", date: new Date().toISOString() }],
    });
    contactId = contact.id;
    operatorId = salesId;

    await signIn(page);
    await page.goto(`/#/contacts/${contactId}/show`);
    await page.getByRole("button", { name: "Log a call" }).click();
  });

  test("logs a call at 1280 px and finds it once after a reload", async ({
    page,
  }) => {
    const composer = page.locator('[data-region="note-composer"]');
    const entries = page
      .locator('[data-region="timeline"]')
      .getByRole("listitem");
    const logged = [
      new RegExp(`^Olive Operator called.*${SUMMARY}.*Spoke with them$`),
      /^Olive Operator added a note/,
    ];

    await choose(page, composer, "Direction", "I called");
    await choose(page, composer, "Outcome", "Spoke with them");
    await composer
      .getByRole("textbox", { name: "What happened" })
      .fill(SUMMARY);
    await composer.getByRole("button", { name: "Save call" }).click();

    await expect(entries).toHaveText(logged);
    await page.reload();
    await expect(entries).toHaveText(logged);
    const events = await readEvents(contactId);
    expect(events).toMatchObject([
      {
        channel: "call",
        direction: "outbound",
        outcome: "spoke",
        summary: SUMMARY,
      },
    ]);
    expect(await readLastSeen(contactId)).toBe(events[0].occurred_at);
  });

  test("refuses patient details", async ({ page }) => {
    const composer = page.locator('[data-region="note-composer"]');
    const text = composer.getByRole("textbox", { name: "What happened" });

    for (const patientText of PATIENT_TEXTS) {
      await text.fill(patientText);
      await expect(composer.getByRole("alert")).toBeHidden();
      await composer.getByRole("button", { name: "Save call" }).click();

      await expect(composer.getByRole("alert")).toHaveText(
        "Not saved: leave out patient, claim and account details.",
      );
      await expect(text).toHaveValue(patientText);
      expect(await readEvents(contactId)).toEqual([]);
    }
  });

  test("logs a text with a follow-up and finds both once after a reload", async ({
    page,
    browser,
  }) => {
    const composer = page.locator('[data-region="note-composer"]');
    const tomorrow = addDays(new Date(), 1);
    const followUp = "Follow up with Avery Activity";
    const expectBothOnce = async (openPage: Page) => {
      await expect(
        openPage.locator('[data-region="timeline"]').getByRole("listitem"),
      ).toHaveText([
        new RegExp(`^Avery Activity texted.*${SUMMARY}$`),
        /^Olive Operator added a note/,
      ]);
      await expect(
        openPage.locator('[data-region="follow-ups"]').getByRole("listitem"),
      ).toHaveText([new RegExp(`^${followUp}`)]);
    };

    await composer.getByRole("button", { name: "Log a text" }).click();
    await choose(page, composer, "Direction", "They texted");
    await composer
      .getByRole("textbox", { name: "What happened" })
      .fill(SUMMARY);
    await composer.getByRole("checkbox", { name: "Add a follow-up" }).check();
    await expect(
      composer.getByRole("textbox", { name: "Follow-up" }),
    ).toHaveValue(followUp);
    await composer.getByLabel("Due date").fill(format(tomorrow, "yyyy-MM-dd"));
    await composer.getByRole("button", { name: "Save text" }).click();

    await expectBothOnce(page);
    await page.reload();
    await expectBothOnce(page);

    const freshContext = await browser.newContext({
      viewport: { width: 1280, height: 800 },
    });
    const freshPage = await freshContext.newPage();
    await signIn(freshPage);
    await freshPage.goto(`/#/contacts/${contactId}/show`);
    await expectBothOnce(freshPage);
    await freshContext.close();

    const events = await readEvents(contactId);
    expect(events).toMatchObject([
      {
        channel: "text",
        direction: "inbound",
        outcome: null,
        summary: SUMMARY,
      },
    ]);
    expect(await readLastSeen(contactId)).toBe(events[0].occurred_at);
    const tasks = await readTasks(contactId);
    expect(tasks).toMatchObject([
      { text: followUp, type: "none", sales_id: operatorId },
    ]);
    expect(isSameDay(tasks[0].due_date, tomorrow)).toBe(true);
  });
});

test.describe("logging activity on a phone", () => {
  test.skip(({ isMobile }) => !isMobile, "the create menu is on phones only");
  test.use({ viewport: { width: 390, height: 844 } });

  test("logs a text with a follow-up at 390 px and finds both after a reload", async ({
    page,
    createSales,
    createContact,
  }) => {
    const { id: salesId } = await createSales({
      first_name: "Olive",
      last_name: "Operator",
      ...OPERATOR,
    });
    const { id: contactId } = await createContact({
      first_name: "Avery",
      last_name: "Activity",
      sales_id: salesId,
    });
    const followUp = "Follow up with Avery Activity";
    const sheet = page.getByRole("dialog", { name: "Log activity" });
    const expectBothOnce = async () => {
      await page.getByRole("tab", { name: "Timeline" }).click();
      await expect(
        page.locator('[data-region="timeline"]').getByRole("listitem"),
      ).toHaveText([new RegExp(`^Olive Operator.*${SUMMARY}$`)]);
      await page.getByRole("tab", { name: "Follow-ups 1" }).click();
      await expect(
        page.locator('[data-region="follow-ups"]').getByRole("listitem"),
      ).toHaveText([new RegExp(`^${followUp}`)]);
    };

    await signIn(page);
    await page.goto(`/#/contacts/${contactId}/show`);
    await page.getByRole("button", { name: "Create" }).click();
    await page.getByRole("menuitem", { name: "Log activity" }).click();
    await sheet.getByRole("button", { name: "Text", exact: true }).click();
    await sheet.getByRole("textbox", { name: "What happened" }).fill(SUMMARY);
    await sheet.getByRole("button", { name: "In 3 days" }).click();
    await sheet.getByRole("button", { name: "Save" }).click();
    await expect(sheet).toBeHidden();

    await expectBothOnce();
    await page.reload();
    await expectBothOnce();

    const events = await readEvents(contactId);
    expect(events).toMatchObject([
      {
        channel: "text",
        direction: "outbound",
        outcome: null,
        summary: SUMMARY,
      },
    ]);
    expect(await readLastSeen(contactId)).toBe(events[0].occurred_at);
    const tasks = await readTasks(contactId);
    expect(tasks).toMatchObject([
      { text: followUp, type: "none", sales_id: salesId },
    ]);
    expect(isSameDay(tasks[0].due_date, addDays(new Date(), 3))).toBe(true);
  });
});
