import { expect, type Locator, type Page } from "@playwright/test";
import { openScreen } from "./parity";

export const sheetOf = (page: Page) =>
  page.getByRole("dialog", { name: "Summit Ortho pilot" });

const waitForSlideIn = async (sheet: Locator) => {
  // Until this attribute goes, the sheet is transparent and has no animation to wait for.
  await expect(sheet).not.toHaveAttribute("data-starting-style");
  await sheet.evaluate((element) =>
    Promise.all(element.getAnimations().map(({ finished }) => finished)),
  );
};

export const openSheet = async (options: Parameters<typeof openScreen>[0]) => {
  const page = await openScreen({ ...options, route: "/deals" });
  await page.getByRole("button", { name: /Summit Ortho pilot/ }).click();
  const sheet = sheetOf(page);
  await expect(sheet.getByText("Orthopedics")).toBeVisible();
  await expect(sheet.getByText("15% of wins")).toBeVisible();
  await expect(sheet.getByText("About $91K a year")).toBeVisible();
  await expect(sheet.locator('[data-region="details"]')).toContainText(
    "Meridian Claims Law, NSA disputes",
  );
  await expect(
    sheet.getByText("Wants the agreement to name both locations."),
  ).toBeVisible();
  await expect(
    sheet.getByText("Won needs a signature date and evidence."),
  ).toBeVisible();
  await expect(sheet.getByText("Lena Ortiz")).toBeVisible();
  await expect(sheet.getByText("Tomas Berg")).toBeVisible();
  await expect(sheet.locator('[data-slot="skeleton"]')).toHaveCount(0);
  await waitForSlideIn(sheet);
  return page;
};
