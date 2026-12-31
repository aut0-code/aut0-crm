import { test, expect } from "./fixtures";

test("user adds a tag to several contacts", async ({
  page,
  isMobile,
  createContact,
  createSales,
  menu,
  dismissToast,
}) => {
  test.skip(isMobile, "Bulk tag is only available on desktop");

  const sales = await createSales({
    email: "john@doe.com",
    first_name: "John",
    last_name: "Doe",
    password: "password",
  });

  await createContact({
    first_name: "Ada",
    last_name: "Lovelace",
    sales_id: sales.id,
    title: "CTO",
  });
  await createContact({
    first_name: "Grace",
    last_name: "Hopper",
    sales_id: sales.id,
    title: "Rear Admiral",
  });

  await page.goto("/");

  await page.getByLabel("Email").fill("john@doe.com");
  await page.getByLabel("Password").fill("password");
  await page.getByRole("button", { name: "Sign in" }).click();

  await expect(page).toHaveTitle(/aut0 CRM/);
  await expect(
    page.getByRole("link", { name: "Contacts", exact: true }),
  ).toBeVisible();

  await menu.goToContacts();
  await expect(page.getByText("Ada Lovelace")).toBeVisible();
  await expect(page.getByText("Grace Hopper")).toBeVisible();

  await page.getByRole("checkbox", { name: "Select Grace Hopper" }).click();
  await page.getByRole("checkbox", { name: "Select all contacts" }).click();

  await page.getByRole("button", { name: "Add tag" }).click();
  await page.getByRole("button", { name: "Create new tag" }).click();
  await page.getByLabel("Tag name").fill("Prospect");
  await page.getByRole("button", { name: "Save" }).click();

  await dismissToast("Tag added to 2 contacts");

  const tagFilter = page
    .getByRole("region", { name: "Contacts tools" })
    .getByRole("button", { name: "Prospect", exact: true });
  await tagFilter.click();
  await expect(tagFilter).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText(/^2 of \d+ people$/)).toBeVisible();
  await expect(page.getByRole("row", { name: "Ada Lovelace" })).toBeVisible();
  await expect(page.getByRole("row", { name: "Grace Hopper" })).toBeVisible();
});
