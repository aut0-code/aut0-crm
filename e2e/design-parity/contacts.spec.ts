import { expect, test } from "@playwright/test";
import { openScreen, seedParityData } from "./parity";

const SEED_TIMEOUT_MS = 120_000;

test.beforeAll(() => {
  test.setTimeout(SEED_TIMEOUT_MS);
  seedParityData();
});

test("contacts opens as Riley Chen with the records of the reference images", async ({
  browser,
}, testInfo) => {
  const page = await openScreen({
    browser,
    testInfo,
    screen: "contacts",
    theme: "light",
  });

  const contacts = page.locator('a[href*="/contacts/"][href$="/show"]');
  await expect(contacts.nth(0)).toContainText("Lena Ortiz");
  await expect(contacts.nth(1)).toContainText("Priya Nair");
  await expect(contacts.nth(2)).toContainText("Marcus Webb");
  await expect(page.getByText("1-9 of 214")).toBeVisible();

  await page.getByRole("button", { name: "R", exact: true }).click();
  await expect(page.getByRole("menu").getByText("Riley Chen")).toBeVisible();
  await page.context().close();
});
