import type { Page } from "@playwright/test";
import { expect, test as base } from "./fixtures";

const BRAND = "aut0 CRM";
const OPERATOR = {
  first_name: "Riley",
  last_name: "Operator",
  email: "riley.operator@example.invalid",
  password: "password",
};

const signIn = async (page: Page) => {
  await page.getByLabel("Email").fill(OPERATOR.email);
  await page.getByLabel("Password").fill(OPERATOR.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByText("Latest Activity")).toBeVisible();
};

const logOut = async (page: Page, isMobile: boolean) => {
  if (isMobile) {
    await page.goto("/#/settings");
    await page.getByRole("button", { name: "Logout" }).click();
  } else {
    await page.getByRole("button", { name: "R", exact: true }).click();
    await expect(
      page.getByRole("menu").getByText("Riley Operator"),
    ).toBeVisible();
    await page.getByRole("menuitem", { name: "Logout" }).click();
  }
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
};

const expectVisibleBrand = async (page: Page) => {
  await expect(
    page.getByText(BRAND, { exact: true }).filter({ visible: true }),
  ).toHaveCount(1);
};

const expectLoadedLogo = async (page: Page) => {
  const logo = page.getByRole("img", { name: BRAND });
  await expect(logo).toHaveCount(1);
  await expect
    .poll(() => logo.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(0);
  return logo.getAttribute("src");
};

const expectNoInheritedIdentity = async (page: Page) => {
  await expect(page).toHaveTitle(BRAND);
  await expect(
    page.getByText(/Atomic CRM/i).filter({ visible: true }),
  ).toHaveCount(0);
};

const test = base.extend<{ seedWorkspace: () => Promise<{ id: number }> }>({
  seedWorkspace: async ({ createSales, createCompany, createContact }, cb) => {
    await cb(async () => {
      const sales = await createSales({ ...OPERATOR, administrator: true });
      const company = await createCompany({
        name: "Brand Shell Practice",
        salesId: sales.id,
      });
      return createContact({
        first_name: "Avery",
        last_name: "Test",
        sales_id: sales.id,
        company_id: company.id,
        notes: [{ text: "Synthetic brand shell note" }],
      });
    });
  },
});

test("shows the aut0 identity on the shell", async ({
  page,
  isMobile,
  seedWorkspace,
}) => {
  await seedWorkspace();
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/");
  await signIn(page);

  const heading = page.getByRole("heading", { level: 1, name: BRAND });
  await expect(heading).toBeVisible();
  const lightLogo = await expectLoadedLogo(page);

  await page.emulateMedia({ colorScheme: "dark" });
  await page.reload();
  await expect(heading).toBeVisible();
  const darkLogo = await expectLoadedLogo(page);
  expect(darkLogo).not.toBe(lightLogo);

  await logOut(page, isMobile);
  await expectVisibleBrand(page);
  await expectLoadedLogo(page);
});

test("makes no third-party requests and shows no inherited identity", async ({
  page,
  isMobile,
  request,
  seedWorkspace,
}) => {
  const hosts = new Set<string>();
  const recordHost = (url: string) => {
    const { protocol, hostname } = new URL(url);
    if (/^(https?|wss?):$/.test(protocol)) hosts.add(hostname);
  };
  page.on("request", (sent) => recordHost(sent.url()));
  page.on("websocket", (socket) => recordHost(socket.url()));

  await page.goto("/");
  await expect(page.getByText(`Welcome to ${BRAND}`)).toBeVisible();
  await expectNoInheritedIdentity(page);

  const contact = await seedWorkspace();
  await page.goto("/");
  await signIn(page);
  await expectNoInheritedIdentity(page);

  await page.goto(`/#/contacts/${contact.id}/show`);
  await expect(page.getByText("Synthetic brand shell note")).toBeVisible();
  await page.waitForLoadState("networkidle");
  await expectNoInheritedIdentity(page);

  await logOut(page, isMobile);
  await expectVisibleBrand(page);
  await expectNoInheritedIdentity(page);

  const manifest = await (await request.get("/manifest.json")).json();
  expect(manifest).toMatchObject({ name: BRAND, short_name: BRAND });

  expect(hosts.size).toBeGreaterThan(0);
  expect(
    [...hosts].filter((host) => !["127.0.0.1", "localhost"].includes(host)),
  ).toEqual([]);
});

test("shows the aut0 setup step on an empty workspace", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("First name").fill(OPERATOR.first_name);
  await page.getByLabel("Last name").fill(OPERATOR.last_name);
  await page.getByLabel("Email").fill(OPERATOR.email);
  await page.getByLabel("Password").fill(OPERATOR.password);
  await page.getByRole("button", { name: "Create account" }).click();

  await expect(page.getByText(`Install ${BRAND}`)).toBeVisible();
  await expect(
    page.getByRole("heading", { level: 1, name: BRAND }),
  ).toBeVisible();
});
