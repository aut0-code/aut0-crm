import type { UserIdentity } from "ra-core";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { createTestAuthProvider, StoryWrapper } from "@/test/StoryWrapper";
import { Sidebar } from "./Sidebar";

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

  it("links to the five sections in order, each 44 px high", async () => {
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
    ]);
    expect(links.map((link) => link.getBoundingClientRect().height)).toEqual(
      links.map(() => LINK_HEIGHT),
    );
  });

  it.each([
    ["/", ["Today"]],
    ["/approvals/7", ["Approvals"]],
    ["/contacts", ["Contacts"]],
    ["/contacts/1/show", ["Contacts"]],
    ["/companies/1", ["Companies"]],
    ["/deals/1/show", ["Deals"]],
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
      .toEqual(["Profile", "Import data", "Changelog", "Log out"]);
  });
});
