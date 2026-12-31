import { test, expect } from "./fixtures";

test("user onboarding", async ({ page, isMobile, menu, dismissToast }) => {
  await page.goto("/");

  // Expect a title "to contain" a substring.
  await expect(page).toHaveTitle(/aut0 CRM/);
  await expect(page.getByText("Welcome to aut0 CRM")).toBeVisible();

  await page.getByLabel("First name").fill("John");
  await page.getByLabel("Last name").fill("Doe");
  await page.getByLabel("Email").fill("john@doe.com");
  await page.getByLabel("Password").fill("password");
  await page.getByRole("button", { name: "Create account" }).click();

  await expect(page.getByText("What's next?")).toBeVisible();
  await expect(page.getByText("1/3 done")).toBeVisible();
  await expect(page.getByText("Install aut0 CRM")).toBeVisible();
  await expect(page.getByText("Add your first contact")).toBeVisible();
  await expect(page.getByText("Add your first note")).toBeVisible();
  await expect(page.getByRole("button", { name: "Import data" })).toBeVisible();

  await page
    .getByRole(isMobile ? "button" : "link", { name: "Add contact" })
    .click();
  await page.waitForLoadState("networkidle");
  await page.getByLabel("Gender").click();
  await page.getByRole("option", { name: "She/Her" }).click();
  await page.getByLabel("First name").fill("Jane");
  await page.getByLabel("Last name").fill("Smith");
  await page.getByLabel("Title or specialty").fill("CEO");
  await page.getByLabel("Practice").click();
  await page.getByPlaceholder("Search").fill("Smith Corp");
  await page.getByText("Create Smith Corp").click();
  const newChannels = page.getByRole("group", {
    name: "New emails and phone numbers",
  });
  for (const [index, { kind, value }] of [
    { kind: "Email", value: "jane@smithcorp.com" },
    { kind: "Phone", value: "+1234567890" },
  ].entries()) {
    await newChannels
      .getByRole("button", { name: "Add email or phone" })
      .click();
    const channel = newChannels.getByRole("listitem").nth(index);
    await channel.getByRole("radio", { name: "Direct" }).click();
    await channel.getByRole("radio", { name: kind }).click();
    await channel.getByLabel("Email or phone number").fill(value);
  }

  await page
    .getByLabel("LinkedIn")
    .fill("https://www.linkedin.com/in/jane-smith");

  await page.getByLabel("Background").fill("Met at a conference.");

  await page.getByRole("switch", { name: "Has newsletter" }).check();

  await expect(page.getByLabel("Account manager")).toHaveText("John Doe");

  await page.getByRole("button", { name: "Save" }).click();

  // Mobile shows no success snackbar
  if (!isMobile) {
    await dismissToast("Element created");
  }

  await expect(
    page.getByRole("heading", {
      level: isMobile ? 2 : 5,
      name: "Jane Smith",
      exact: true,
    }),
  ).toBeVisible();
  await expect(page.getByText("CEO at Smith Corp")).toBeVisible();

  await menu.goToDashboard();
  await page.waitForLoadState("networkidle");

  await expect(page.getByText("2/3 done")).toBeVisible();

  await page
    .getByRole(isMobile ? "button" : "link", { name: "Add note" })
    .click();

  await page.waitForLoadState("networkidle");

  await page.getByPlaceholder("Add a note").fill("This is a note about Jane.");
  await page
    .getByRole("button", { name: isMobile ? "Save" : "Add this note" })
    .click();

  // Mobile shows no success snackbar
  if (!isMobile) {
    await dismissToast("Note added");
  }

  await expect(
    page.getByText(isMobile ? "Me" : "You added a note", { exact: false }),
  ).toBeVisible();
  await expect(page.getByText("This is a note about Jane.")).toBeVisible();

  await menu.goToDashboard();

  await page.waitForLoadState("networkidle");

  await expect(page.getByText("Latest Activity")).toBeVisible();
  await expect(
    page.getByText("Latest Activity").locator("xpath=../.."),
  ).toHaveText(/You added company Smith Corp today at/);

  await expect(
    page.getByText("Latest Activity").locator("xpath=../.."),
  ).toHaveText(/You added Jane Smith to Smith Corp today at/);

  await expect(
    page.getByText("Latest Activity").locator("xpath=../.."),
  ).toHaveText(/You added a note about Jane Smith today at/);
});
