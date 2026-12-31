# Design parity

## Source paths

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

   The `phone-contacts` reference shows a first page of six contacts, so open it at `#/contacts?perPage=6` for `app-bar`, `list` and the whole screen. For dark, set `colorScheme` to `"dark"` in the script. For the whole screen, omit `<region>` in the first command and compare `test-results/design-parity-screen.png` with `reference/<theme>/phone-contacts.png`. Plain `#/contacts` loads 25 contacts, so the top 20 px of a seventh row show above the tab bar. That is the normal first page, not a style defect.

   `MATCH` means the region is identical to the design within the tolerance of `compare.mjs`. `DIFFERENT` gives the reason, and `test-results/design-parity-diff.png` marks the changed pixels in red. `MISSING` means that no ticket has built this region yet. Until a redesign ticket ships its region, `MISSING` or `DIFFERENT` is expected and does not fail this journey. Do not raise the tolerance, mask an area or replace a reference image.

   The dark theme has full-screen references only. Crop `reference/dark/<screen>.png` with the region's `x, y, width, height` from `regions.json`, from the rounded-down left and top to the rounded-up right and bottom, and compare the crop.

## Teardown and evidence

Keep both seed outputs, the output of steps 4 to 6, `test-results/design-parity-screen.png`, the diff image of a region that a ticket claims to match, and the tested commit. Then discard the lane: the seeded drafts and decisions cannot be deleted. The Playwright fixtures reset data, so run no spec in the observation lane.
