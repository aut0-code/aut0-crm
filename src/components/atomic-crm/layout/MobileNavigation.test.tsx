import type { ReactNode } from "react";
import { focusManager } from "@tanstack/react-query";
import { useLocation } from "react-router";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { buildContact, StoryWrapper } from "@/test/StoryWrapper";
import { config } from "../root/config";
import { MobileNavigation } from "./MobileNavigation";

const { fetchMock } = vi.hoisted(() => {
  window._atomicCrmConfig = {};
  return { fetchMock: vi.fn<() => Promise<Response>>() };
});
vi.mock("../providers/supabase/supabase", async () => {
  const { createClient } = await import("@supabase/supabase-js");
  const client = createClient("http://crm.invalid", "test-key", {
    auth: { persistSession: false },
    global: { fetch: fetchMock },
  });
  return { getSupabaseClient: () => client };
});

const MIN_TAP_TARGET = 44;
const LINK = "rgb(37, 88, 196)";
const MUTED = "rgb(95, 104, 117)";

const PhoneLayout = ({ children }: { children: ReactNode }) => (
  <>
    {children}
    <output aria-label="Current path">{useLocation().pathname}</output>
    <MobileNavigation />
  </>
);

const renderAt = (path: string) =>
  render(
    <StoryWrapper
      data={{ contacts: [buildContact()] }}
      initialEntries={[path]}
      layout={PhoneLayout}
    >
      <p>Today page</p>
    </StoryWrapper>,
  );

const tabBar = () => page.getByRole("navigation", { name: "CRM navigation" });

describe("MobileNavigation", () => {
  beforeEach(async () => {
    await page.viewport(390, 844);
    return () => page.viewport(1280, 800);
  });

  it.each([
    { name: "Today", from: "/more", path: "/" },
    { name: "Approvals", from: "/", path: "/approvals" },
    { name: "Contacts", from: "/", path: "/contacts" },
    { name: "More", from: "/", path: "/more" },
  ])("the $name tab opens $path", async ({ name, from, path }) => {
    const screen = await renderAt(from);
    const tab = tabBar().getByRole("link", { name });

    await tab.click();

    await expect
      .element(screen.getByLabelText("Current path"))
      .toHaveTextContent(path);
    await expect.element(tab).toHaveAttribute("aria-current", "page");
  });

  it.each([
    ["/", "Today"],
    ["/approvals/7", "Approvals"],
    ["/contacts/1/show", "Contacts"],
    ["/more", "More"],
    ["/tasks", "More"],
    ["/companies/1/show", "More"],
    ["/deals", "More"],
    ["/campaigns", "More"],
    ["/profile", "More"],
    ["/settings", "More"],
    ["/settings/google", "More"],
    ["/changelog", "More"],
  ])("on %s only %s looks current", async (path, current) => {
    await renderAt(path);
    await expect.element(tabBar()).toBeVisible();

    const looks = tabBar()
      .getByRole("link")
      .elements()
      .map((tab) => {
        const { color, fontWeight } = getComputedStyle(tab);
        const isCurrent = tab.getAttribute("aria-current") === "page";
        return [tab.textContent, isCurrent, color, fontWeight];
      });

    expect(looks).toEqual(
      ["Today", "Approvals", "Contacts", "More"].map((name) =>
        name === current
          ? [name, true, LINK, "600"]
          : [name, false, MUTED, "500"],
      ),
    );
  });

  it("the create button offers contact, note and task, and opens the contact form", async () => {
    const screen = await renderAt("/");

    await screen.getByRole("button", { name: "Create" }).click();
    const choices = screen.getByRole("menuitem");
    await expect
      .poll(() => choices.elements().map((choice) => choice.textContent))
      .toEqual(["Contact", "Note", "Task"]);
    await choices.first().click();

    await expect.element(screen.getByLabelText(/^First name/)).toBeVisible();
  });

  it.each([320, 390])(
    "keeps every target at least 44 px without sideways scroll at %i px",
    async (width) => {
      await page.viewport(width, 844);
      await renderAt("/");
      await expect.element(tabBar()).toBeVisible();

      const targets = [
        ...tabBar().getByRole("link").elements(),
        tabBar().getByRole("button", { name: "Create" }).element(),
      ].map((target) => target.getBoundingClientRect());

      expect(targets).toHaveLength(5);
      for (const target of targets) {
        expect(target.width).toBeGreaterThanOrEqual(MIN_TAP_TARGET);
        expect(target.height).toBeGreaterThanOrEqual(MIN_TAP_TARGET);
      }
      const bar = tabBar().element();
      expect(bar.scrollWidth).toBeLessThanOrEqual(bar.clientWidth);
    },
  );

  describe("with a Supabase backend", () => {
    beforeEach(() => {
      config.supabaseUrl = "http://crm.invalid";
      fetchMock.mockReset();
      return () => {
        delete config.supabaseUrl;
        focusManager.setFocused(undefined);
      };
    });

    it("shows the pending approval count, and no count after an error", async () => {
      fetchMock.mockImplementation(
        async () => new Response(null, { headers: { "Content-Range": "*/3" } }),
      );
      await renderAt("/");
      const approvals = tabBar().getByRole("link", { name: /Approvals$/ });
      await expect.element(approvals).toHaveTextContent("3Approvals");
      fetchMock.mockImplementation(
        async () => new Response(null, { status: 403 }),
      );

      focusManager.setFocused(false);
      focusManager.setFocused(true);

      await expect.element(approvals).toHaveTextContent("Approvals");
    });
  });
});
