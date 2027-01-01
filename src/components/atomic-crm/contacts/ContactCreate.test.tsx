import { render } from "vitest-browser-react";

import { ContactCreateBasic } from "./ContactCreate.stories";
import { page } from "vitest/browser";

import { buildCompany, StoryWrapper } from "@/test/StoryWrapper";
import { ContactCreateSheet } from "./ContactCreateSheet";

describe("ContactCreate", () => {
  beforeAll(() => {
    page.viewport(1600, 900);
  });

  it("heads the page with its title", async () => {
    const screen = await render(<ContactCreateBasic silent />);

    const heading = screen.getByRole("heading", {
      level: 1,
      name: "New contact",
    });
    await expect.element(heading).toBeVisible();
    expect(heading.element().closest('[data-region="title"]')).not.toBeNull();
  });

  it("shows empty email and phone placeholder inputs", async () => {
    const screen = await render(<ContactCreateBasic />);

    await expect.element(screen.getByPlaceholder("Email")).toBeInTheDocument();
    await expect
      .element(screen.getByPlaceholder("Phone number"))
      .toBeInTheDocument();
  });

  it("does not submit empty email and phone entries", async () => {
    const createMock = vi
      .fn()
      .mockImplementation(async (resource: string, params: any) => {
        if (resource === "contacts") {
          return { data: { id: 1, ...params.data } as any };
        }
      });

    const screen = await render(
      <ContactCreateBasic silent dataProvider={{ create: createMock }} />,
    );

    await expect.element(screen.getByPlaceholder("Email")).toBeInTheDocument();

    // Fill required fields only
    await screen.getByLabelText(/first name/i).fill("Ada");
    await screen.getByLabelText(/last name/i).fill("Lovelace");

    await screen.getByRole("button", { name: "Save contact" }).click();

    await expect
      .poll(() => screen.getByText("Element created"))
      .toBeInTheDocument();
    await screen.getByLabelText("Close toast").click();

    await expect(createMock).toBeCalledTimes(1);

    await expect(createMock).toBeCalledWith(
      expect.anything(),
      expect.objectContaining({
        data: expect.objectContaining({
          email_jsonb: null,
          phone_jsonb: null,
        }),
      }),
    );
  });

  it("submits only filled email and phone entries, stripping empty ones", async () => {
    const createMock = vi.fn().mockResolvedValue({ data: {} });
    const screen = await render(
      <ContactCreateBasic
        dataProvider={{
          create: createMock,
        }}
        silent
      />,
    );

    await expect.element(screen.getByPlaceholder("Email")).toBeInTheDocument();

    // Fill required fields
    await screen.getByLabelText(/first name/i).fill("Ada");
    await screen.getByLabelText(/last name/i).fill("Lovelace");

    // Fill email but leave phone empty
    await screen.getByPlaceholder("Email").fill("ada@example.com");

    await screen.getByRole("button", { name: "Save contact" }).click();

    await expect.poll(() => createMock).toBeCalledTimes(1);

    expect(createMock).toBeCalledWith(
      expect.anything(),
      expect.objectContaining({
        data: expect.objectContaining({
          email_jsonb: [{ email: "ada@example.com", type: "Work" }],
          phone_jsonb: null,
        }),
      }),
    );
  });

  it("submits both email and phone when filled", async () => {
    const createMock = vi.fn().mockResolvedValue({ data: {} });

    const screen = await render(
      <ContactCreateBasic
        silent
        dataProvider={{
          create: createMock,
        }}
      />,
    );

    await expect.element(screen.getByPlaceholder("Email")).toBeInTheDocument();

    // Fill required fields
    await screen.getByLabelText(/first name/i).fill("Ada");
    await screen.getByLabelText(/last name/i).fill("Lovelace");

    // Fill both email and phone
    await screen.getByPlaceholder("Email").fill("ada@example.com");
    await screen.getByPlaceholder("Phone number").fill("+1234567890");

    await screen.getByRole("button", { name: "Save contact" }).click();

    await expect.poll(() => createMock).toBeCalledTimes(1);

    expect(createMock).toBeCalledWith(
      expect.anything(),
      expect.objectContaining({
        data: expect.objectContaining({
          email_jsonb: [{ email: "ada@example.com", type: "Work" }],
          phone_jsonb: [{ number: "+1234567890", type: "Work" }],
        }),
      }),
    );
  });

  it("saves every field of the three sections", async () => {
    const createMock = vi.fn().mockResolvedValue({ data: { id: 2 } });
    const screen = await render(
      <ContactCreateBasic
        silent
        companies={[buildCompany({ id: 7, name: "Harbor" })]}
        dataProvider={{ create: createMock }}
      />,
    );
    const field = (name: string) =>
      screen.getByLabelText(name, { exact: true });

    await field("First name (required)").fill("Ada");
    await field("Last name (required)").fill("Lovelace");
    await field("Title or specialty").fill("Surgeon");
    await field("Practice").click();
    await screen.getByRole("option", { name: "Harbor" }).click();
    await expect.element(field("Gender")).toHaveTextContent("Choose");
    await field("Gender").click();
    await screen.getByRole("option", { name: "She/Her" }).click();
    await field("LinkedIn").fill("https://www.linkedin.com/in/ada");
    await screen.getByPlaceholder("Email").fill("ada@example.com");
    await screen.getByPlaceholder("Phone number").fill("555 010 0142");
    await field("Background").fill("Met at a conference.");
    await screen.getByRole("switch", { name: "Has newsletter" }).click();
    await screen.getByRole("button", { name: "Save contact" }).click();

    await expect.poll(() => createMock).toBeCalledTimes(1);
    expect(createMock.mock.calls[0][1].data).toMatchObject({
      first_name: "Ada",
      last_name: "Lovelace",
      title: "Surgeon",
      company_id: 7,
      gender: "female",
      linkedin_url: "https://www.linkedin.com/in/ada",
      email_jsonb: [{ email: "ada@example.com", type: "Work" }],
      phone_jsonb: [{ number: "555 010 0142", type: "Work" }],
      background: "Met at a conference.",
      has_newsletter: true,
      sales_id: 0,
    });
  });

  it("asks for both names and saves no gender the user did not choose", async () => {
    const createMock = vi.fn().mockResolvedValue({ data: { id: 2 } });
    const screen = await render(
      <ContactCreateBasic silent dataProvider={{ create: createMock }} />,
    );
    const lastName = screen.getByLabelText("Last name (required)");
    const save = screen.getByRole("button", { name: "Save contact" });
    await screen.getByLabelText("First name (required)").fill("Ada");

    await save.click();

    await expect.element(lastName).toHaveAccessibleDescription("Required");
    expect(createMock).not.toHaveBeenCalled();
    await lastName.fill("Lovelace");
    await save.click();
    await expect.poll(() => createMock).toBeCalledTimes(1);
    expect(createMock.mock.calls[0][1].data.gender ?? null).toBeNull();
  });

  // The database gives a new contact without an owner to its creator.
  it.each([
    { form: "page", renderForm: () => render(<ContactCreateBasic silent />) },
    {
      form: "sheet",
      renderForm: () =>
        render(
          <StoryWrapper silent>
            <ContactCreateSheet open onOpenChange={() => {}} />
          </StoryWrapper>,
        ),
    },
  ])(
    "defaults the account manager to me and does not offer Nobody in the $form",
    async ({ renderForm }) => {
      const screen = await renderForm();
      const manager = screen.getByRole("combobox", { name: "Account manager" });
      await expect.element(manager).toHaveTextContent("Jane Doe");

      await manager.click();

      await expect
        .element(screen.getByRole("option", { name: "Jane Doe" }))
        .toBeVisible();
      expect(
        screen
          .getByRole("option")
          .elements()
          .map((option) => option.textContent),
      ).toEqual(["Jane Doe"]);
    },
  );
});
