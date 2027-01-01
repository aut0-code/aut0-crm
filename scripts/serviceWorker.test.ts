import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { preview, type PreviewServer } from "vite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const SETUP_TIMEOUT_MS = 120_000;
const TEST_TIMEOUT_MS = 30_000;
const EXPIRED_LINK = "#error=access_denied&error_code=otp_expired";
const EXPIRED_RESET = "Password reset links expire and can be used once.";
const EXPIRED_INVITATION = "Invitation links expire and can be used once.";

let outDir: string;
let server: PreviewServer;
let browser: Browser;
let appUrl: string;
let page: Page;

const open = (path: string) => page.goto(new URL(path, appUrl).href);

const readPage = () => page.locator("body").innerText();

describe(
  "the service worker of the built app",
  { timeout: TEST_TIMEOUT_MS },
  () => {
    beforeAll(async () => {
      outDir = mkdtempSync(join(tmpdir(), "service-worker-"));
      execFileSync(
        process.execPath,
        ["node_modules/vite/bin/vite.js", "build", "--outDir", outDir],
        {
          env: {
            ...process.env,
            // Any other value opens the bundle report in a browser.
            NODE_ENV: "CI",
            VITE_SUPABASE_URL: "http://127.0.0.1:9",
            VITE_SB_PUBLISHABLE_KEY: "synthetic-key",
          },
          stdio: "pipe",
        },
      );
      server = await preview({
        configFile: false,
        logLevel: "silent",
        build: { outDir },
        preview: { host: "127.0.0.1", port: 0 },
      });
      appUrl = server.resolvedUrls!.local[0];
      browser = await chromium.launch();
    }, SETUP_TIMEOUT_MS);

    afterAll(async () => {
      await browser?.close();
      await server?.close();
      rmSync(outDir, { recursive: true, force: true });
    });

    beforeEach(async () => {
      const context = await browser.newContext();
      page = await context.newPage();
      await page.goto(appUrl);
      await page.waitForFunction(() => navigator.serviceWorker.controller);
      return () => context.close();
    });

    it("lets an expired reset link explain itself and offer a new one", async () => {
      await open(`/auth-callback.html?link=recovery${EXPIRED_LINK}`);

      await expect.poll(readPage, { timeout: 10_000 }).toContain(EXPIRED_RESET);
      await page.getByRole("link", { name: "Request a new link" }).waitFor();
    });

    it("lets an expired invitation show the invitation text", async () => {
      await open(`/auth-callback.html${EXPIRED_LINK}`);

      await expect
        .poll(readPage, { timeout: 10_000 })
        .toContain(EXPIRED_INVITATION);
    });

    it("still opens the app offline from any other address", async () => {
      await page.context().setOffline(true);

      const response = await open("/?source=bookmark");

      expect(response?.fromServiceWorker()).toBe(true);
      expect(await page.title()).toBe("aut0 CRM");
    });
  },
);
