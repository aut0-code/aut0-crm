import type { Locator, Page } from "@playwright/test";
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

const readLastSeen = async (contactId: number) => {
  const { data, error } = await adminSupabase
    .from("contacts")
    .select("last_seen")
    .eq("id", contactId)
    .single();
  if (error) throw error;
  return data.last_seen;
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

test.describe("logging a call from the contact page", () => {
  test.skip(
    ({ isMobile }) => isMobile,
    "the phone contact page has no composer",
  );
  test.use({ viewport: { width: 1280, height: 800 } });

  let contactId: number;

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

    await page.goto("/");
    await page.getByLabel("Email").fill(OPERATOR.email);
    await page.getByLabel("Password").fill(OPERATOR.password);
    const signIn = page.getByRole("button", { name: "Sign in" });
    await signIn.click();
    await expect(signIn).toBeHidden();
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
});
