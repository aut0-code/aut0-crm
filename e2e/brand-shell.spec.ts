import type { Locator, Page } from "@playwright/test";
import { expect, test as base } from "./fixtures";
import { personCard } from "./personCard";

const BRAND = "aut0 CRM";
const OPERATOR = {
  first_name: "Riley",
  last_name: "Operator",
  email: "riley.operator@example.invalid",
  password: "password",
};

const MEMBER = {
  first_name: "Morgan",
  last_name: "Member",
  email: "morgan.member@example.invalid",
  password: OPERATOR.password,
};
const SECTIONS = [
  ["Approvals", "/approvals"],
  ["Contacts", "/contacts"],
  ["Companies", "/companies"],
  ["Deals", "/deals"],
  ["Campaigns", "/campaigns"],
  ["Today", "/"],
];
const MORE_PAGES = [
  ["Follow-ups", "/tasks"],
  ["Companies", "/companies"],
  ["Deals", "/deals"],
  ["Campaigns", "/campaigns"],
  ["Profile", "/profile"],
  ["Settings", "/settings"],
  ["Google connections", "/settings/google"],
];
const MENU_PAGES = [
  ["Profile", "/profile"],
  ["Users", "/sales"],
  ["Settings", "/settings"],
  ["Google connections", "/settings/google"],
  ["Import data", "/import"],
  ["Changelog", "/changelog"],
];

const LONG_LAST_NAME =
  "Montgomery-Featherstonehaugh-Wolfeschlegelsteinhausenbergerdorff";
const PAPER = "rgb(252, 252, 250)";
const NAVY = "rgb(26, 46, 69)";
const COBALT = "rgb(45, 106, 227)";
const BRAND_FONT = '"Outfit Variable", ui-sans-serif, system-ui, sans-serif';

const signIn = async (page: Page, email = OPERATOR.email) => {
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(OPERATOR.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByText("Latest Activity")).toBeVisible();
};

const openPersonCard = (page: Page) =>
  personCard(page, "Riley Operator").click();

const logOut = async (page: Page, isMobile: boolean) => {
  if (isMobile) {
    await page.getByRole("link", { name: "More", exact: true }).click();
    await page.getByRole("button", { name: /^Sign out/ }).click();
  } else {
    await openPersonCard(page);
    await page.getByRole("menuitem", { name: "Log out" }).click();
  }
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
};

const shellBrand = (page: Page, isMobile: boolean) =>
  isMobile
    ? page.getByRole("heading", { level: 1, name: BRAND })
    : page.getByRole("link", { name: BRAND, exact: true });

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

const contactHeading = (page: Page) =>
  page.getByRole("heading", { name: "Avery Test", exact: true });

const loadedFonts = (page: Page) =>
  page.evaluate(async () => {
    await document.fonts.ready;
    return [...document.fonts]
      .filter(({ status }) => status === "loaded")
      .map(({ family }) => family.replaceAll('"', ""));
  });

const searchButton = (page: Page) =>
  page.getByRole("button", { name: "Search", exact: true });

const contactActions = (page: Page) =>
  page.getByRole("button", { name: "More contact actions" });

const expectBrandFonts = async (heading: Locator, control: Locator) => {
  await expect(heading).toHaveCSS("font-family", BRAND_FONT);
  await expect(control).toHaveCSS("font-family", BRAND_FONT);
};

const expectNoSidewaysScroll = async (page: Page) => {
  const overflow = await page
    .getByRole("main")
    .evaluate((main) => [
      main.scrollWidth - main.clientWidth,
      document.documentElement.scrollWidth - window.innerWidth,
    ]);
  expect(Math.max(...overflow)).toBeLessThanOrEqual(0);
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

  await expect(shellBrand(page, isMobile)).toBeVisible();
  const lightLogo = await expectLoadedLogo(page);

  await page.emulateMedia({ colorScheme: "dark" });
  await page.reload();
  await expect(shellBrand(page, isMobile)).toBeVisible();
  const darkLogo = await expectLoadedLogo(page);
  expect(darkLogo).toBe(lightLogo);

  await logOut(page, isMobile);
  await expectLoadedLogo(page);
});

test("opens every section from the sidebar and the person card menu at 1280 by 800", async ({
  page,
  isMobile,
  createSales,
  seedWorkspace,
}) => {
  test.skip(isMobile, "Phones keep the bottom navigation");
  await page.setViewportSize({ width: 1280, height: 800 });
  await seedWorkspace();
  await createSales({ ...MEMBER, administrator: false });
  await page.goto("/");
  await signIn(page);

  const links = page.getByRole("navigation", { name: "Main" });
  for (const [name, hash] of SECTIONS) {
    const link = links.getByRole("link", { name, exact: true });
    await link.click();
    await expect(page).toHaveURL(new RegExp(`#${hash}(\\?.*)?$`));
    await expect(link).toHaveAttribute("aria-current", "page");
  }
  await links.getByRole("link", { name: "Today" }).click();
  await expect(page.getByText("Latest Activity")).toBeVisible();

  await expect(personCard(page, "Riley Operator Administrator")).toBeInViewport(
    { ratio: 1 },
  );
  await openPersonCard(page);
  await expect(page.getByRole("menuitem")).toHaveText([
    "Profile",
    "Users",
    "Settings",
    "Google connections",
    "Import data",
    "Changelog",
    "Log out",
  ]);
  for (const [name, hash] of MENU_PAGES) {
    await page.getByRole("menuitem", { name }).click();
    await expect(page).toHaveURL(new RegExp(`#${hash}(\\?.*)?$`));
    await openPersonCard(page);
  }
  await page.getByRole("menuitem", { name: "Log out" }).click();

  await signIn(page, MEMBER.email);
  await personCard(page, "Morgan Member Member").click();
  await expect(page.getByRole("menuitem")).toHaveText([
    "Profile",
    "Google connections",
    "Import data",
    "Changelog",
    "Log out",
  ]);
});

test("opens every section from the More page on phones", async ({
  page,
  isMobile,
  seedWorkspace,
}) => {
  test.skip(!isMobile, "The sidebar has these sections on desktop");
  await page.setViewportSize({ width: 390, height: 844 });
  await seedWorkspace();
  await page.goto("/");
  await signIn(page);

  const more = page.getByRole("link", { name: "More", exact: true });
  const main = page.getByRole("main");
  for (const [name, hash] of MORE_PAGES) {
    await more.click();
    await main.getByRole("link", { name: new RegExp(`^${name}`) }).click();
    await expect(page).toHaveURL(new RegExp(`#${hash}(\\?.*)?$`));
    await expect(more).toHaveAttribute("aria-current", "page");
  }

  await more.click();
  await main
    .getByRole("link", { name: /^Companies\s*1 provider, 0 RCM companies$/ })
    .click();
  await main.getByRole("link", { name: /Brand Shell Practice/ }).click();
  await expect(
    main.getByRole("heading", { name: "Brand Shell Practice" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Back to list" }).click();
  await expect(page).toHaveURL(/#\/companies$/);
  await expect(
    main.getByRole("link", { name: /Brand Shell Practice/ }),
  ).toBeVisible();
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
  await expectLoadedLogo(page);
  await expectNoInheritedIdentity(page);

  const manifest = await (await request.get("/manifest.json")).json();
  expect(manifest).toMatchObject({ name: BRAND, short_name: BRAND });

  expect(hosts.size).toBeGreaterThan(0);
  expect(
    [...hosts].filter((host) => !["127.0.0.1", "localhost"].includes(host)),
  ).toEqual([]);
});

test("shows the aut0 setup step on an empty workspace", async ({
  page,
  isMobile,
}) => {
  await page.goto("/");
  await page.getByLabel("First name").fill(OPERATOR.first_name);
  await page.getByLabel("Last name").fill(OPERATOR.last_name);
  await page.getByLabel("Email").fill(OPERATOR.email);
  await page.getByLabel("Password").fill(OPERATOR.password);
  await page.getByRole("button", { name: "Create account" }).click();

  await expect(page.getByText(`Install ${BRAND}`)).toBeVisible();
  await expect(shellBrand(page, isMobile)).toBeVisible();
});

test("renders aut0 tokens and Outfit headings and controls", async ({
  page,
  isMobile,
  seedWorkspace,
}) => {
  const contact = await seedWorkspace();
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/");
  await signIn(page);

  await expect(page.locator("body")).toHaveCSS("background-color", PAPER);
  await expect(page.locator("body")).toHaveCSS("color", NAVY);
  await expect(page.locator("body")).toHaveCSS("font-family", BRAND_FONT);
  await expectBrandFonts(shellBrand(page, isMobile), searchButton(page));

  await page.goto(`/#/contacts/${contact.id}/show`);
  await expect(page.getByText("Synthetic brand shell note")).toBeVisible();
  await expectBrandFonts(contactHeading(page), contactActions(page));
  expect([...new Set(await loadedFonts(page))]).toEqual(["Outfit Variable"]);
});

test("falls back to local fonts when the bundled font files fail to load", async ({
  page,
  seedWorkspace,
}) => {
  const pageErrors: Error[] = [];
  page.on("pageerror", (error) => pageErrors.push(error));
  await page.route("**/*.woff2", (route) => route.abort());
  const contact = await seedWorkspace();

  await page.goto("/");
  await signIn(page);
  await page.goto(`/#/contacts/${contact.id}/show`);

  await expect(page.getByText("Synthetic brand shell note")).toBeVisible();
  await expectBrandFonts(contactHeading(page), contactActions(page));
  expect(await loadedFonts(page)).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test("keeps navigation usable by keyboard and at narrow widths with long names", async ({
  page,
  isMobile,
  createSales,
  createCompany,
  createContact,
}) => {
  const sales = await createSales({ ...OPERATOR, administrator: true });
  const company = await createCompany({
    name: `${LONG_LAST_NAME} Family Practice`,
    salesId: sales.id,
  });
  const contact = await createContact({
    first_name: "Alexandria",
    last_name: LONG_LAST_NAME,
    sales_id: sales.id,
    company_id: company.id,
    notes: [{ text: "Synthetic brand shell note" }],
  });
  await page.setViewportSize(
    isMobile ? { width: 390, height: 844 } : { width: 1280, height: 800 },
  );
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/");
  await signIn(page);
  await expectNoSidewaysScroll(page);

  const contactsLink = page.getByRole("link", {
    name: "Contacts",
    exact: true,
  });
  await contactsLink.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(contactsLink).toBeFocused();
  await expect(contactsLink).toHaveCSS("outline-color", COBALT);
  await page.keyboard.press("Enter");
  await expect(page.getByText("Latest Activity")).toBeHidden();
  await expect(
    page.getByText(`Alexandria ${LONG_LAST_NAME}`).first(),
  ).toBeVisible();
  await expectNoSidewaysScroll(page);

  for (const { path, control } of [
    { path: `/contacts/${contact.id}/show`, control: contactActions(page) },
    { path: `/companies/${company.id}/show`, control: searchButton(page) },
  ]) {
    await page.goto(`/#${path}`);
    await expect(
      page.getByRole("heading", { name: LONG_LAST_NAME }).last(),
    ).toBeVisible();
    await expectNoSidewaysScroll(page);
    await expect(control).toBeInViewport({ ratio: 1 });
  }
});

test("reaches the shell by keyboard in reading order on a record page", async ({
  page,
  isMobile,
  seedWorkspace,
}) => {
  test.skip(isMobile, "Phones keep the bottom navigation");
  await seedWorkspace();
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/");
  await signIn(page);
  const pageTitle = page.getByRole("heading", { level: 1 });
  await expect(pageTitle).toHaveCount(1);
  await expect(pageTitle).toHaveText("Today");
  await page.goto("/#/companies");
  await page.getByRole("link", { name: "Brand Shell Practice" }).click();

  const topbar = page.getByRole("banner");
  const breadcrumb = topbar.getByRole("navigation", { name: "Breadcrumb" });
  await expect(breadcrumb.getByText("Brand Shell Practice")).toBeVisible();
  await expect(page).toHaveTitle(BRAND);
  await expect(page.getByRole("banner")).toHaveCount(1);
  await expect(page.getByRole("main")).toHaveCount(1);
  await expect(pageTitle).toHaveCount(1);
  await expect(page.getByRole("main").locator(pageTitle)).toHaveText(
    "Brand Shell Practice",
  );

  const links = page.getByRole("navigation", { name: "Main" });
  const controls = [
    page.getByRole("link", { name: BRAND, exact: true }),
    ...[
      "Today",
      "Approvals",
      "Contacts",
      "Companies",
      "Deals",
      "Campaigns",
    ].map((name) => links.getByRole("link", { name, exact: true })),
    personCard(page, "Riley Operator"),
    breadcrumb.getByRole("link", { name: "Companies" }),
    ...["Search", "Change theme", "Refresh"].map((name) =>
      topbar.getByRole("button", { name, exact: true }),
    ),
  ];
  await controls[1].focus();
  await page.keyboard.press("Shift+Tab");
  for (const control of controls) {
    await expect(control).toBeFocused();
    await expect(control).toHaveCSS("outline-width", "2px");
    await expect(control).toHaveCSS("outline-style", "solid");
    await expect(control).toHaveCSS("outline-color", COBALT);
    await page.keyboard.press("Tab");
  }
  await expect(page.getByRole("main").locator(":focus")).toHaveCount(1);
});
