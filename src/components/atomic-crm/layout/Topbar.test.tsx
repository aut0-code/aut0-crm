import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { buildCompany, buildContact, StoryWrapper } from "@/test/StoryWrapper";
import { Layout } from "./Layout";

const renderApp = (path: string, companyName = "Summit Ortho") =>
  render(
    <StoryWrapper
      data={{
        companies: [buildCompany({ id: 1, name: companyName })],
        contacts: [buildContact({ id: 1 })],
      }}
      initialEntries={[path]}
      layout={Layout}
    >
      <p>Today page</p>
    </StoryWrapper>,
  );

const topbar = () => page.getByRole("banner");
const breadcrumb = () =>
  topbar().getByRole("navigation", { name: "Breadcrumb" });

describe("Topbar", () => {
  beforeEach(async () => {
    await page.viewport(1440, 900);
  });

  it("shows the trail of a company record until the user leaves it", async () => {
    await renderApp("/companies/1/show");
    await expect
      .element(breadcrumb().getByText("Summit Ortho"))
      .toHaveAttribute("aria-current", "page");

    await breadcrumb().getByRole("link", { name: "Companies" }).click();

    await expect.element(breadcrumb()).not.toBeInTheDocument();
    await expect
      .element(page.getByRole("link", { name: /Summit Ortho/ }))
      .toHaveAttribute("href", "/companies/1/show");
  });

  it("shows Contacts, the contact's name and Edit on a contact's edit form", async () => {
    await renderApp("/contacts/1");

    await expect
      .element(breadcrumb().getByText("Edit"))
      .toHaveAttribute("aria-current", "page");
    await expect
      .element(breadcrumb().getByRole("link", { name: "Contacts" }))
      .toHaveAttribute("href", "/contacts");
    await expect
      .element(breadcrumb().getByRole("link", { name: "Ada Lovelace" }))
      .toHaveAttribute("href", "/contacts/1/show");
    await expect
      .element(breadcrumb())
      .toHaveTextContent("ContactsAda LovelaceEdit");
  });

  it("shows Contacts and New contact on a new contact", async () => {
    await renderApp("/contacts/create");

    await expect
      .element(breadcrumb().getByText("New contact"))
      .toHaveAttribute("aria-current", "page");
    await expect
      .element(breadcrumb().getByRole("link", { name: "Contacts" }))
      .toHaveAttribute("href", "/contacts");
    await expect.element(breadcrumb()).toHaveTextContent("ContactsNew contact");
  });

  it("shows no trail on a page that sets none", async () => {
    await renderApp("/");

    await expect.element(page.getByText("Today page")).toBeVisible();
    await expect.element(topbar()).toBeVisible();
    await expect.element(breadcrumb()).not.toBeInTheDocument();
  });

  it("wraps a long record name instead of scrolling sideways", async () => {
    await page.viewport(800, 900);
    const longName = "Montgomery".repeat(12);
    await renderApp("/companies/1/show", longName);
    await expect.element(breadcrumb().getByText(longName)).toBeVisible();

    const { scrollWidth, clientWidth } = topbar().element();

    expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
  });
});
