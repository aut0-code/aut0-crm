import { describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";
import {
  StoryWrapper,
  buildCompany,
  buildContact,
  buildDeal,
  createCrmDb,
} from "@/test/StoryWrapper";

import { createDataProvider } from "../providers/fakerest";

const SUMMIT = 7;
const GLOBEX = 8;

const renderCompanyPage = async (
  deals = [buildDeal({ company_id: GLOBEX })],
) => {
  const dataProvider = createDataProvider({
    db: createCrmDb({
      companies: [
        buildCompany({ id: SUMMIT, name: "Summit Ortho" }),
        buildCompany({ id: GLOBEX, name: "Globex" }),
      ],
      contacts: [buildContact({ company_id: GLOBEX })],
      deals,
    }),
    silent: true,
  });
  const create = vi.fn(dataProvider.create);
  const screen = await render(
    <StoryWrapper
      dataProvider={{ ...dataProvider, create }}
      initialEntries={[`/companies/${SUMMIT}/show`]}
    >
      {null}
    </StoryWrapper>,
  );
  const createdIn = (resource: string) =>
    create.mock.calls.find(([name]) => name === resource)?.[1].data;
  return { screen, createdIn };
};

describe("DealCreate from a company page", () => {
  it.each([
    { device: "desktop", width: 1280, deals: undefined },
    { device: "mobile", width: 390, deals: undefined },
    { device: "desktop, as the first deal", width: 1280, deals: [] },
  ])(
    "creates a contact in the company picked instead of the prefilled one on $device",
    async ({ width, deals }) => {
      await page.viewport(width, 844);
      const { screen, createdIn } = await renderCompanyPage(deals);
      await screen.getByRole("link", { name: "New deal" }).click();
      const company = screen.getByRole("combobox", { name: /^Company/ });
      await expect.element(company).toHaveTextContent("Summit Ortho");

      await company.click();
      await screen.getByRole("option", { name: "Globex" }).click();
      await saveDealWithNewContact(screen, "Globex");

      await expect
        .poll(() => createdIn("deals"))
        .toMatchObject({ name: "New agreement", company_id: GLOBEX });
      expect(createdIn("contacts")).toMatchObject({
        first_name: "Grace",
        last_name: "Hopper",
        company_id: GLOBEX,
      });
    },
  );

  it("creates a contact in the prefilled company when it is kept", async () => {
    await page.viewport(1280, 844);
    const { screen, createdIn } = await renderCompanyPage();
    await screen.getByRole("link", { name: "New deal" }).click();

    await saveDealWithNewContact(screen, "Summit Ortho");

    await expect
      .poll(() => createdIn("deals"))
      .toMatchObject({ name: "New agreement", company_id: SUMMIT });
    expect(createdIn("contacts")).toMatchObject({ company_id: SUMMIT });
  });
});

const saveDealWithNewContact = async (
  screen: Awaited<ReturnType<typeof render>>,
  expectedPractice: string,
) => {
  const dealForm = screen.getByRole("dialog", { name: /deal/i });
  await dealForm.getByRole("textbox", { name: /^Name/ }).fill("New agreement");
  const contacts = dealForm
    .getByRole("group")
    .filter({ has: page.getByText("Contacts", { exact: true }) })
    .getByPlaceholder("Search");
  await contacts.click();
  await userEvent.type(contacts, "Grace Hopper");
  await screen.getByRole("option", { name: /Create Grace Hopper/ }).click();

  const sheet = screen.getByRole("dialog", { name: /contact/i });
  await expect
    .element(sheet.getByRole("combobox", { name: /practice/i }))
    .toHaveTextContent(expectedPractice);
  await sheet.getByRole("button", { name: /^save$/i }).click();
  await expect.element(sheet).not.toBeInTheDocument();
  await dealForm.getByRole("button", { name: /^save$/i }).click();
};
