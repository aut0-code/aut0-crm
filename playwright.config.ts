import { defineConfig, devices } from "@playwright/test";

/**
 * Read environment variables from file.
 * https://github.com/motdotla/dotenv
 */
import dotenv from "dotenv";
import path from "path";
import { fileURLToPath } from "url";
const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, ".env.e2e") });

const PROSPECT_LIST_SPEC = "**/prospect-list.spec.ts";
const COMPOSE_DRAFT_SPEC = "**/compose-draft.spec.ts";
const PROVIDER_EDIT_SPEC = "**/provider-edit.spec.ts";
const DESIGN_PARITY_SPECS = "**/design-parity/**/*.spec.ts";

/**
 * See https://playwright.dev/docs/test-configuration.
 */
export default defineConfig({
  testDir: "./e2e",
  /* Run tests in files in parallel */
  fullyParallel: false,
  /* Fail the build on CI if you accidentally left test.only in the source code. */
  forbidOnly: !!process.env.CI,
  /* Retry on CI only */
  retries: process.env.CI ? 2 : 0,
  /* No parallel tests on CI as we depends on the same db. */
  workers: 1,
  /* Reporter to use. See https://playwright.dev/docs/test-reporters */
  reporter: "list",
  /* Shared settings for all the projects below. See https://playwright.dev/docs/api/class-testoptions. */
  use: {
    /* Base URL for `page.goto('/')`. Overridable so an isolated e2e-smoke run can
       point the specs at its own per-slot app port (audit D7). Default matches the
       makefile's `start-app-e2e` port. */
    baseURL: process.env.PLAYWRIGHT_BASE_URL || "http://localhost:5175",

    /* Collect trace when retrying the failed test. See https://playwright.dev/docs/trace-viewer */
    trace: "on-first-retry",
    actionTimeout: 5000,
  },

  /* Configure projects for major browsers */
  projects: [
    {
      name: "chromium",
      testIgnore: [
        PROSPECT_LIST_SPEC,
        COMPOSE_DRAFT_SPEC,
        PROVIDER_EDIT_SPEC,
        DESIGN_PARITY_SPECS,
      ],
      use: {
        ...devices["Desktop Chrome"],
        ...(process.env.CI && { channel: "chromium-headless-shell" }),
      },
    },

    /* Test against mobile viewports. */
    {
      name: "Mobile Chrome",
      testIgnore: [
        PROSPECT_LIST_SPEC,
        COMPOSE_DRAFT_SPEC,
        PROVIDER_EDIT_SPEC,
        DESIGN_PARITY_SPECS,
      ],
      use: {
        ...devices["Pixel 5"],
        ...(process.env.CI && { channel: "chromium-headless-shell" }),
      },
    },
    /* These two run after the general projects: their restricted contacts cannot be deleted, so resetDb leaves them behind.
       The specs set the desktop and mobile viewports themselves. */
    {
      name: "prospect-list",
      testMatch: PROSPECT_LIST_SPEC,
      dependencies: ["chromium", "Mobile Chrome"],
      use: {
        ...devices["Desktop Chrome"],
        ...(process.env.CI && { channel: "chromium-headless-shell" }),
      },
    },
    {
      name: "compose-draft",
      testMatch: COMPOSE_DRAFT_SPEC,
      dependencies: ["chromium", "Mobile Chrome"],
      use: {
        ...devices["Desktop Chrome"],
        ...(process.env.CI && { channel: "chromium-headless-shell" }),
      },
    },
    /* The spec sets the desktop and mobile viewports itself. */
    {
      name: "provider-edit",
      testMatch: PROVIDER_EDIT_SPEC,
      dependencies: ["prospect-list"],
      use: {
        ...devices["Desktop Chrome"],
        ...(process.env.CI && { channel: "chromium-headless-shell" }),
      },
    },
    /* Runs last, because resetDb of the other specs would delete the accounts it seeds.
       The channel and flags reproduce the reference images, so they never vary. */
    {
      name: "design-parity",
      testMatch: DESIGN_PARITY_SPECS,
      dependencies: ["compose-draft", "provider-edit"],
      workers: 1,
      timeout: 90_000,
      use: {
        ...devices["Desktop Chrome"],
        deviceScaleFactor: 1,
        channel: "chromium-headless-shell",
        launchOptions: {
          args: [
            "--font-render-hinting=none",
            "--disable-lcd-text",
            "--force-color-profile=srgb",
          ],
        },
      },
    },
    // Uncomment to test against additional devices

    /* Test against desktop browsers. */
    // {
    //   name: "chromium",
    //   use: { ...devices["Desktop Chrome"] },
    // },

    /* Test against additional mobile browsers. */
    // {
    //   name: "firefox",
    //   use: { ...devices["Desktop Firefox"] },
    // },
    // {
    //   name: "Mobile Safari",
    //   use: { ...devices["iPhone 12"] },
    // },

    /* Test against branded browsers. */
    // {
    //   name: 'Microsoft Edge',
    //   use: { ...devices['Desktop Edge'], channel: 'msedge' },
    // },
    // {
    //   name: 'Google Chrome',
    //   use: { ...devices['Desktop Chrome'], channel: 'chrome' },
    // },
  ],
});
