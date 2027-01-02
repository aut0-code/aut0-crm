import { focusManager } from "@tanstack/react-query";
import type { UserIdentity } from "ra-core";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { createTestAuthProvider, StoryWrapper } from "@/test/StoryWrapper";
import { config } from "../root/config";
import { MAIN_LINKS } from "./side-section/testSidebar.test.helper";
import { Sidebar } from "./Sidebar";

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

const OPERATOR = "Riley Chen";
const LINK_HEIGHT = 44;

const renderSidebar = ({
  identity = {},
  path = "/",
  deniedResources = [],
}: {
  identity?: Partial<UserIdentity>;
  path?: string;
  deniedResources?: string[];
} = {}) =>
  render(
    <StoryWrapper
      initialEntries={[path]}
      authProvider={{
        ...createTestAuthProvider(),
        canAccess: async ({ resource }) => !deniedResources.includes(resource),
        getIdentity: async () => ({ id: 0, fullName: OPERATOR, ...identity }),
      }}
      layout={() => <Sidebar />}
    >
      {null}
    </StoryWrapper>,
  );

const menuItemNames = () =>
  page
    .getByRole("menuitem")
    .elements()
    .map((item) => item.textContent);

describe("Sidebar", () => {
  beforeEach(async () => {
    await page.viewport(1280, 800);
  });

  it("links to the six sections in order, each 44 px high", async () => {
    const screen = await renderSidebar();
    const navigation = screen.getByRole("navigation", { name: "Main" });
    await expect.element(navigation).toBeVisible();

    const links = navigation.getByRole("link").elements();

    expect(
      links.map((link) => [link.textContent, link.getAttribute("href")]),
    ).toEqual([
      ["Today", "/"],
      ["Approvals", "/approvals"],
      ["Contacts", "/contacts"],
      ["Companies", "/companies"],
      ["Deals", "/deals"],
      ["Campaigns", "/campaigns"],
    ]);
    expect(links.map((link) => link.getBoundingClientRect().height)).toEqual(
      links.map(() => LINK_HEIGHT),
    );
  });

  it("has the main links that the side section tests draw above the section", async () => {
    const screen = await renderSidebar();
    const navigation = screen.getByRole("navigation", { name: "Main" });
    await expect.element(navigation).toBeVisible();

    const links = navigation.getByRole("link").elements();

    expect(MAIN_LINKS).toEqual(links.map((link) => link.textContent));
  });

  it.each([
    ["/", ["Today"]],
    ["/approvals/7", ["Approvals"]],
    ["/contacts", ["Contacts"]],
    ["/contacts/1/show", ["Contacts"]],
    ["/companies/1", ["Companies"]],
    ["/deals/1/show", ["Deals"]],
    ["/campaigns", ["Campaigns"]],
    ["/settings", []],
  ])("marks the current section on %s", async (path, current) => {
    const screen = await renderSidebar({ path });
    const navigation = screen.getByRole("navigation", { name: "Main" });
    await expect.element(navigation).toBeVisible();

    const marked = navigation
      .getByRole("link")
      .elements()
      .filter((link) => link.getAttribute("aria-current") === "page")
      .map((link) => link.textContent);

    expect(marked).toEqual(current);
  });

  it("opens Campaigns from the keyboard with visible focus", async () => {
    const screen = await renderSidebar();
    const campaigns = screen.getByRole("link", { name: "Campaigns" });
    await expect.element(campaigns).not.toHaveAttribute("aria-current");

    (
      screen.getByRole("link", { name: "Deals" }).element() as HTMLElement
    ).focus();
    await userEvent.keyboard("{Tab}");

    await expect.element(campaigns).toHaveFocus();
    const { outlineStyle, outlineWidth } = getComputedStyle(
      campaigns.element(),
    );
    expect({ outlineStyle, outlineWidth }).toEqual({
      outlineStyle: "solid",
      outlineWidth: "2px",
    });

    await userEvent.keyboard("{Enter}");

    await expect.element(campaigns).toHaveAttribute("aria-current", "page");
    await expect.element(campaigns).toHaveFocus();
  });

  it.each([
    { crmRole: "approver", administrator: true, role: "Approver" },
    {
      crmRole: "approver",
      actorType: "agent",
      administrator: true,
      role: "Administrator",
    },
    { crmRole: "approver", actorType: "agent", role: "Agent" },
    { crmRole: "agent", role: "Agent" },
    { actorType: "agent", administrator: true, role: "Administrator" },
    { administrator: false, role: "Member" },
  ])(
    "shows $role for crm role $crmRole, actor type $actorType and administrator $administrator",
    async ({ role, ...identity }) => {
      const screen = await renderSidebar({ identity });

      await expect
        .element(screen.getByRole("button", { name: `${OPERATOR} ${role}` }))
        .toBeVisible();
    },
  );

  it("opens the full user menu above the person card", async () => {
    const screen = await renderSidebar();
    const card = screen.getByRole("button", { name: /^Riley Chen/ });

    await card.click();

    const menu = screen.getByRole("menu");
    await expect
      .poll(menuItemNames)
      .toEqual([
        "Profile",
        "Users",
        "Settings",
        "Google connections",
        "Import data",
        "Changelog",
        "Log out",
      ]);
    await expect
      .poll(() => menu.element().getBoundingClientRect().bottom)
      .toBeLessThanOrEqual(card.element().getBoundingClientRect().top);
  });

  it("hides Users and Settings from a member without access", async () => {
    const screen = await renderSidebar({
      deniedResources: ["sales", "configuration"],
    });

    await screen.getByRole("button", { name: /^Riley Chen/ }).click();

    await expect
      .poll(menuItemNames)
      .toEqual([
        "Profile",
        "Google connections",
        "Import data",
        "Changelog",
        "Log out",
      ]);
    await expect
      .element(screen.getByRole("menuitem", { name: "Google connections" }))
      .toHaveAttribute("href", "/settings/google");
  });
});

describe("Approvals waiting count", () => {
  const approvalsLink = () => page.getByRole("link", { name: /^Approvals/ });
  const answerCount = (count: number) =>
    fetchMock.mockImplementation(
      async () =>
        new Response(null, { headers: { "Content-Range": `*/${count}` } }),
    );
  const refuseCount = () =>
    fetchMock.mockImplementation(
      async () => new Response(null, { status: 403 }),
    );

  beforeEach(async () => {
    await page.viewport(1280, 800);
    config.supabaseUrl = "http://crm.invalid";
    fetchMock.mockReset();
    return () => {
      delete config.supabaseUrl;
      focusManager.setFocused(undefined);
      document.documentElement.classList.remove("dark");
    };
  });

  it.each([
    [3, "3"],
    [100, "99+"],
  ])("shows %i waiting drafts as %s", async (count, label) => {
    answerCount(count);

    await renderSidebar();

    await expect
      .element(approvalsLink().getByText(label, { exact: true }))
      .toBeVisible();
  });

  it("draws the badge as on the board in both themes", async () => {
    answerCount(3);
    await renderSidebar();
    const badge = approvalsLink().getByText("3", { exact: true });
    await expect.element(badge).toBeVisible();

    for (const theme of ["light", "dark"]) {
      document.documentElement.classList.toggle("dark", theme === "dark");
      const { width, height } = badge.element().getBoundingClientRect();
      const { backgroundColor, color, fontSize, fontWeight } = getComputedStyle(
        badge.element(),
      );
      expect({
        width,
        height,
        backgroundColor,
        color,
        fontSize,
        fontWeight,
      }).toEqual({
        width: 22,
        height: 22,
        backgroundColor: "rgb(255, 255, 255)",
        color: "rgb(26, 46, 69)",
        fontSize: "12.5px",
        fontWeight: "600",
      });
    }
  });

  it("shows no badge until the count has loaded", async () => {
    let answer = (_response: Response) => {};
    fetchMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    await renderSidebar();
    await expect.poll(() => fetchMock.mock.calls).toHaveLength(1);
    await expect.element(approvalsLink()).toHaveTextContent("Approvals");

    answer(new Response(null, { headers: { "Content-Range": "*/3" } }));

    await expect.element(approvalsLink()).toHaveTextContent("Approvals3");
  });

  it.each([
    ["no draft is waiting any more", () => answerCount(0)],
    ["refreshing the count fails", refuseCount],
  ])("removes the badge when %s", async (_change, answer) => {
    answerCount(3);
    await renderSidebar();
    await expect.element(approvalsLink()).toHaveTextContent("Approvals3");
    answer();

    focusManager.setFocused(false);
    focusManager.setFocused(true);

    await expect.element(approvalsLink()).toHaveTextContent("Approvals");
  });

  it("asks for no count without a Supabase backend", async () => {
    delete config.supabaseUrl;

    await renderSidebar();

    await expect.element(approvalsLink()).toHaveTextContent("Approvals");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
