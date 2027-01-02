# Design parity

## Source paths

- `e2e/design-parity/full-screens.spec.ts`, `parity.ts`
- `docs/design/crm-redesign/**`: the reference images, `parity-data.json`, `regions.json` and `compare.mjs`
- `scripts/fixtures/seedDesignParity.ts`, `scripts/fixtures/designParityRows.ts`
- `src/components/atomic-crm/contacts/ContactList.tsx`, `ContactListContent.tsx`
- `src/components/atomic-crm/companies/CompanyShow.tsx`, `CompanyAside.tsx`, `CompanyRoster.tsx`, `CurrentVendorCard.tsx`

## How to get to it

Setup: a fresh isolated lane from the skill's Launch section. `factory-setup.sh` and `factory-boot.sh` print the lane's `app_port` and `api_port`. Use them for `<app_port>` and `<api_port>` below: 5175 and 54341 on slot 0. On a shifted lane slot, run `export VITE_SUPABASE_URL=http://127.0.0.1:<api_port>` first. Do not sign up an operator: the seed brings its own accounts.

1. Seed the sample data from the checkout.

   ```sh
   node scripts/fixtures/seedDesignParity.ts
   ```

   It prints `seed_result=PASS`, `seed_status=created`, `seed_total_companies=61`, `seed_total_providers=54`, `seed_total_rcm_companies=7`, `seed_total_contacts=214`, `seed_total_deals=11`, `seed_total_open_deals=6` and `seed_total_pending_drafts=3`. `seed_skipped` names the values that have no column yet.
2. Run the same command again. It prints `seed_status=unchanged` with the same totals.
3. Write the browser script. It opens Chromium with the flags that reproduce the reference images, sets the viewport of the screen, the time zone and the fixed time before the first page load, and signs in as Riley Chen.

   ```sh
   mkdir -p test-results
   cat > test-results/design-parity.mjs <<'SCRIPT'
   import { readFileSync } from "node:fs";
   import { chromium } from "playwright";
   import { DESIGN_PARITY_PASSWORD, readParityData } from "../scripts/fixtures/designParityRows.ts";
   const [url, screen, region] = process.argv.slice(2);
   const { protocol, hostname } = new URL(url);
   if (protocol !== "file:" && !["127.0.0.1", "localhost"].includes(hostname)) throw new Error("Local lane only");
   const { now, timezone, viewer, sales } = readParityData();
   const regions = JSON.parse(readFileSync("docs/design/crm-redesign/regions.json", "utf8"));
   const [width, height] = regions[screen].viewport;
   const browser = await chromium.launch({
     args: ["--font-render-hinting=none", "--disable-lcd-text", "--force-color-profile=srgb"],
   });
   try {
     const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1, timezoneId: timezone, locale: "en-US", colorScheme: "light" });
     await page.clock.setFixedTime(now);
     await page.goto(url);
     if (protocol !== "file:") {
       await page.getByLabel("Email").fill(sales.find(({ key }) => key === viewer).email);
       await page.getByLabel("Password").fill(DESIGN_PARITY_PASSWORD);
       await page.getByRole("button", { name: "Sign in", exact: true }).click();
       await page.getByRole("button", { name: "Sign in", exact: true }).waitFor({ state: "detached" });
       // The click leaves the pointer where the next screen may show a hover style.
       await page.mouse.move(0, 0);
     }
     await page.waitForLoadState("networkidle");
     await page.waitForFunction(() => !document.querySelector('[data-slot="skeleton"]'));
     await page.evaluate(() => document.fonts.ready);
     console.log(await page.evaluate(() => new Date().toString()));
     await page.screenshot({ path: "test-results/design-parity-screen.png" });
     if (region) {
       const element = page.locator(`[data-region="${region}"]`);
       if (await element.count()) {
         await element.screenshot({ path: "test-results/design-parity-actual.png", animations: "disabled", caret: "hide" });
       } else {
         console.log(`MISSING: no element has data-region="${region}"`);
         process.exitCode = 1;
       }
     } else {
       console.log(await page.locator("main").innerText());
     }
   } finally {
     await browser.close();
   }
   SCRIPT
   ```

4. Open the contacts list.

   ```sh
   node test-results/design-parity.mjs "http://127.0.0.1:<app_port>/#/contacts" contacts
   ```

   The first line is `Wed Dec 30 2026 10:05:00 GMT-0500 (Eastern Standard Time)`. The first three contacts are Lena Ortiz, Priya Nair and Marcus Webb, in this order. The pager reads `1 to 25 of 214 contacts`. `test-results/design-parity-screen.png` shows the same list.
5. Check the comparison itself on the committed board of the same screen. It must print `MATCH: 0.000% of pixels changed`. If it does not, this lane cannot judge a region: report the setup, not the app.

   ```sh
   rm -f test-results/design-parity-actual.png
   node test-results/design-parity.mjs "file://$PWD/docs/design/crm-redesign/boards/light/contacts.html" contacts table &&
     node docs/design/crm-redesign/compare.mjs test-results/design-parity-actual.png \
       docs/design/crm-redesign/reference/regions/contacts/table.png test-results/design-parity-diff.png
   ```

6. Compare a region of the running app the same way. Take `<screen>` and `<route>` from the Screens table in `docs/design/crm-redesign/README.md`, and `<region>` from that screen in `regions.json`.

   ```sh
   rm -f test-results/design-parity-actual.png
   node test-results/design-parity.mjs "http://127.0.0.1:<app_port>/<route>" <screen> <region> &&
     node docs/design/crm-redesign/compare.mjs test-results/design-parity-actual.png \
       docs/design/crm-redesign/reference/regions/<screen>/<region>.png test-results/design-parity-diff.png
   ```

   Open `phone-contacts` at plain `#/contacts`. For dark, set `colorScheme` to `"dark"` in the script. For the whole screen, omit `<region>` in the first command and compare `test-results/design-parity-screen.png` with `reference/<theme>/phone-contacts.png`. The page loads 25 contacts, and at the top of the page the seventh waits below the tab bar.

   `MATCH` means the region is identical to the design within the tolerance of `compare.mjs`. `DIFFERENT` gives the reason, and `test-results/design-parity-diff.png` marks the changed pixels in red. `MISSING` means that no ticket has built this region yet. Until a redesign ticket ships its region, `MISSING` or `DIFFERENT` is expected and does not fail this journey. Do not raise the tolerance, mask an area or replace a reference image.

   The dark theme has full-screen references only. Crop `reference/dark/<screen>.png` with the region's `x, y, width, height` from `regions.json`, from the rounded-down left and top to the rounded-up right and bottom, and compare the crop.

7. Capture the whole screens and judge them blind. The first script opens each screen in light and dark, at its viewport in `regions.json`. For Today it first opens Dana Ruiz, Owen Blake, Priya Nair, Marcus Webb and Lena Ortiz. For Lena Ortiz it opens her from the contacts list filtered by Hot. It takes each picture after the refresh button in the top bar has stopped spinning. Name screens after the URL to capture only those.

   ```sh
   cat > test-results/whole-screens.mjs <<'SCRIPT'
   import { mkdirSync } from "node:fs";
   import { chromium } from "playwright";
   import { findCompanyRoute, openPage, openScreen } from "../e2e/design-parity/parity.ts";
   const [baseURL, ...only] = process.argv.slice(2);
   const testInfo = { project: { use: { baseURL } } };
   const contacts = "/contacts?perPage=9";
   const hotContacts = `${contacts}&filter=${encodeURIComponent(JSON.stringify({ status: "hot" }))}`;
   const visible = (locator) => locator.first().waitFor({ timeout: 30_000 });
   const contact = (page, name) => page.locator('main a[href*="/contacts/"][href$="/show"]', { hasText: name }).first();
   const go = (page, hash) => page.goto(new URL(hash, page.url()).href);
   const still = async (page) => {
     for (let last = "", now = null; last !== now; ) {
       last = now;
       await page.waitForFunction(() => !document.querySelector('.animate-spin, [data-slot="skeleton"]'));
       await page.waitForTimeout(500);
       now = await page.content();
     }
     await page.evaluate(() => document.fonts.ready);
   };
   const at = (route) => (options) => openScreen({ ...options, route });
   const company = (name) => async (options) => at(await findCompanyRoute(options.browser, testInfo, name))(options);
   // Enter leaves no pointer on the page. A click would show a hover style in the picture.
   const lena = (isPhone) => async (options) => {
     const page = await at(isPhone ? contacts : hotContacts)(options);
     await contact(page, "Lena Ortiz").press("Enter");
     await visible(page.getByRole("link", { name: "Call" }));
     await visible(page.locator('[data-region="timeline"]').getByText("Pending approval"));
     return page;
   };
   const SCREENS = {
     today: async (options) => {
       const page = await at(contacts)(options);
       const names = ["Dana Ruiz", "Owen Blake", "Priya Nair", "Marcus Webb", "Lena Ortiz"];
       const hrefs = [];
       for (const name of names) hrefs.push(await contact(page, name).getAttribute("href"));
       for (const [index, name] of names.entries()) {
         await go(page, hrefs[index]);
         await visible(page.getByRole("heading", { name, exact: true }));
       }
       await go(page, "#/");
       return page;
     },
     approvals: at("/approvals"),
     contacts: at(contacts),
     contact: lena(false),
     companies: at("/companies?perPage=9"),
     company: company(/Summit Ortho/),
     "rcm-company": company(/Clearpath RCM/),
     deals: at("/deals"),
     deal: async (options) => {
       const page = await at("/deals")(options);
       await page.getByRole("button", { name: /Summit Ortho pilot/ }).click();
       await page.mouse.move(0, 0);
       await visible(page.getByRole("dialog").getByText("Tomas Berg"));
       return page;
     },
     "phone-today": at("/"),
     "phone-approval": async (options) => {
       const page = await at("/approvals")(options);
       await page.getByRole("link", { name: "Intro for the anesthesia group" }).press("Enter");
       await visible(page.getByRole("heading", { name: "Recipient 1 of 3" }));
       return page;
     },
     "phone-contacts": at("/contacts"),
     "phone-contact": lena(true),
     "phone-deals": at("/deals"),
     "phone-more": at("/more"),
     "phone-sign-in": async (options) => {
       const page = await openPage(options);
       await page.route("**/config.js", async (route) => {
         const response = await route.fetch();
         const body = `${await response.text()}\nwindow._atomicCrmConfig.googleSignInDomain = "aut0.io";`;
         await route.fulfill({ response, body });
       });
       await page.goto(`${baseURL}/#/login`);
       await visible(page.getByRole("button", { name: "Sign in with Google" }));
       return page;
     },
   };
   const browser = await chromium.launch({
     args: ["--font-render-hinting=none", "--disable-lcd-text", "--force-color-profile=srgb"],
   });
   mkdirSync("test-results/screens", { recursive: true });
   try {
     for (const screen of only.length ? only : Object.keys(SCREENS)) {
       for (const theme of ["light", "dark"]) {
         const page = await SCREENS[screen]({ browser, testInfo, screen, theme });
         await still(page);
         await page.screenshot({ path: `test-results/screens/${theme}-${screen}.png`, animations: "disabled", caret: "hide" });
         console.log(`captured ${theme} ${screen}`);
         await page.context().close();
       }
     }
   } finally {
     await browser.close();
   }
   SCRIPT
   node test-results/whole-screens.mjs "http://127.0.0.1:<app_port>"
   ```

   The second script puts each picture beside its reference, without labels and in a random order. It writes the answers to `test-results/pairs-key.json`: the side that shows the running app. Lena Ortiz (`contact`) is cut to rows 0 to 1200 in both images, because #373 added the Provider research card below them after the design was approved. The More page (`phone-more`) is cut to rows 0 to 469, because #968 added the Google connections card below them, where the drawing is empty.

   ```sh
   cat > test-results/pair.mjs <<'SCRIPT'
   import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
   import { PNG } from "pngjs";
   // #373 added the Provider research card below row 1200, and #968 the Google connections card below row 469. The drawing is empty there.
   const ROWS = { contact: 1201, "phone-more": 470 };
   const GAP = 24;
   const key = {};
   mkdirSync("test-results/pairs", { recursive: true });
   for (const file of readdirSync("test-results/screens")) {
     const [, theme, screen] = file.match(/^(light|dark)-(.+)\.png$/);
     const app = PNG.sync.read(readFileSync(`test-results/screens/${file}`));
     const reference = PNG.sync.read(readFileSync(`docs/design/crm-redesign/reference/${theme}/${screen}.png`));
     const isAppLeft = Math.random() < 0.5;
     const [left, right] = isAppLeft ? [app, reference] : [reference, app];
     const rows = ROWS[screen] ?? Math.max(left.height, right.height);
     const pair = new PNG({ width: left.width + GAP + right.width, height: rows });
     PNG.bitblt(left, pair, 0, 0, left.width, Math.min(rows, left.height), 0, 0);
     PNG.bitblt(right, pair, 0, 0, right.width, Math.min(rows, right.height), left.width + GAP, 0);
     writeFileSync(`test-results/pairs/${file}`, PNG.sync.write(pair));
     key[file] = isAppLeft ? "left" : "right";
   }
   writeFileSync("test-results/pairs-key.json", JSON.stringify(key, null, 2));
   console.log(`${Object.keys(key).length} pairs written`);
   SCRIPT
   node test-results/pair.mjs
   ```

   Open each image in `test-results/pairs/` and write down which side is the running app and what gives it away, or that you cannot tell. Only then open the key. A difference that a person can name fails the screen. Report it with its pair, and with the diff image of `compare.mjs`. Do not fix it here.
8. Check every sidebar page at four widths.

   ```sh
   cat > test-results/widths.mjs <<'SCRIPT'
   import { mkdirSync } from "node:fs";
   import { chromium } from "playwright";
   import { openScreen } from "../e2e/design-parity/parity.ts";
   const [baseURL] = process.argv.slice(2);
   const browser = await chromium.launch();
   mkdirSync("test-results/widths", { recursive: true });
   try {
     const page = await openScreen({ browser, testInfo: { project: { use: { baseURL } } }, screen: "today", theme: "light" });
     for (const width of [1024, 1280, 1920, 320]) {
       await page.setViewportSize({ width, height: 900 });
       for (const name of ["today", "approvals", "contacts", "companies", "deals"]) {
         await page.goto(`${baseURL}/#/${name === "today" ? "" : name}`);
         await page.waitForTimeout(1_000);
         await page.waitForFunction(() => !document.querySelector('.animate-spin, [data-slot="skeleton"]'));
         const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
         console.log(`${width} ${name} overflow=${overflow}`);
         await page.screenshot({ path: `test-results/widths/${width}-${name}.png`, fullPage: true });
       }
     }
   } finally {
     await browser.close();
   }
   SCRIPT
   node test-results/widths.mjs "http://127.0.0.1:<app_port>"
   ```

   Each of the 20 lines ends in `overflow=0` or a negative number. Then look at each image in `test-results/widths/`: nothing overlaps or is cut off.

## Teardown and evidence

Keep both seed outputs, the output of steps 4 to 8, the pairs with your notes and the key, `test-results/design-parity-screen.png`, the diff image of a region that a ticket claims to match, and the tested commit. Then discard the lane: the seeded drafts and decisions cannot be deleted. The Playwright fixtures reset data, so run no spec in the observation lane.
