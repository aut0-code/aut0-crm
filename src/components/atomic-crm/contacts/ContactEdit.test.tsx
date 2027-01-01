import type { ComponentProps } from "react";
import { render } from "vitest-browser-react";
import {
  buildCompany,
  buildContact,
  buildSale,
  createCrmDb,
  StoryWrapper,
} from "@/test/StoryWrapper";
import { createDataProvider } from "../providers/fakerest";
import type { Db } from "../providers/fakerest/dataGenerator/types";
import {
  ContactEditBasic,
  ContactEditWithEmailsAndPhones,
} from "./ContactEdit.stories";
import {
  ContactEditBasic as ContactEditMobileBasic,
  ContactEditWithEmailsAndPhones as ContactEditMobileWithEmailsAndPhones,
} from "./ContactEdit.mobile.stories";
import { page, userEvent } from "vitest/browser";

// A real image: the editor crops what the user picked before submitting it
const buildPicture = async () => {
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 64;
  canvas.getContext("2d")!.fillRect(0, 0, 64, 64);
  const blob = await new Promise<Blob>((resolve) =>
    canvas.toBlob((result) => resolve(result!), "image/png"),
  );
  return new File([blob], "ada.png", { type: "image/png" });
};

const LENA_DATA: Partial<Db> = {
  companies: [buildCompany({ id: 1, name: "Summit Ortho" })],
  contacts: [
    buildContact({
      id: 1,
      first_name: "Lena",
      last_name: "Ortiz",
      company_id: 1,
      tags: [2, 1],
    }),
  ],
  tags: [
    { id: 1, name: "Colorado", color: "#eddcd2" },
    { id: 2, name: "Owner operator", color: "#fff1e6" },
    { id: 3, name: "Referral", color: "#c5dedd" },
  ],
};

const renderLena = (
  path: string,
  dataProvider: ComponentProps<typeof StoryWrapper>["dataProvider"] = {},
) => {
  const update = vi.fn(async (_resource: string, { data }: any) => ({ data }));
  const screen = render(
    <StoryWrapper
      silent
      initialEntries={[path]}
      data={LENA_DATA}
      dataProvider={{ ...dataProvider, update: update as any }}
    >
      {null}
    </StoryWrapper>,
  );
  return { screen, update };
};

const LATE_ANSWER_MS = 500;

// Every input loads its own choices, so any of them can be the last to appear.
const answerLate = (resource: string, data: Partial<Db>) => {
  const { getList } = createDataProvider({
    db: createCrmDb(data),
    silent: true,
  });
  return (async (requested, params) => {
    if (requested === resource) {
      await new Promise((resolve) => setTimeout(resolve, LATE_ANSWER_MS));
    }
    return getList(requested, params);
  }) as typeof getList;
};

const toneOf = (element: Element) => {
  const { backgroundColor, color } = getComputedStyle(element);
  return { backgroundColor, color };
};

const LONG_TAGS =
  "Owner operator, Colorado, Referral, High priority, Orthopedic surgery";
const LONG_MANAGER =
  "Bartholomew-Alexander Featherstonehaugh-Cholmondeley Montgomery";
const LONG_PRACTICE =
  "Rocky Mountain Orthopedic Surgery and Sports Medicine Associates";

const renderLongValues = (path: string) =>
  render(
    <StoryWrapper
      silent
      initialEntries={[path]}
      data={{
        companies: [buildCompany({ id: 1, name: LONG_PRACTICE })],
        contacts: [
          buildContact({ id: 1, company_id: 1, tags: [1, 2, 3, 4, 5] }),
        ],
        sales: [
          buildSale({
            first_name: "Bartholomew-Alexander",
            last_name: "Featherstonehaugh-Cholmondeley Montgomery",
          }),
        ],
        tags: LONG_TAGS.split(", ").map((name, index) => ({
          id: index + 1,
          name,
          color: "#eddcd2",
        })),
      }}
    >
      {null}
    </StoryWrapper>,
  );

const expectControlsToFit = async () => {
  for (const [name, value] of [
    ["Tags", LONG_TAGS],
    ["Account manager", LONG_MANAGER],
    ["Practice", LONG_PRACTICE],
  ]) {
    const control = page.getByRole("combobox", { name });
    await expect.element(control).toHaveTextContent(value);
    const column = control.element().closest('[data-slot="form-item"]')!;
    const chevron = control.element().querySelector("svg")!;
    const { left, right } = column.getBoundingClientRect();
    const box = control.element().getBoundingClientRect();

    expect.soft([name, box.left, box.right]).toEqual([name, left, right]);
    expect
      .soft(chevron.getBoundingClientRect().right, `${name} chevron`)
      .toBeLessThan(right);
  }
};

const openEditSheet = async (screen: Awaited<ReturnType<typeof render>>) => {
  await screen.getByRole("button", { name: "More contact actions" }).click();
  await screen.getByRole("menuitem", { name: "Edit contact" }).click();
};

describe("ContactEdit", () => {
  describe("desktop", () => {
    beforeAll(() => {
      page.viewport(1600, 900);
    });

    it("heads the page with its title", async () => {
      const screen = await render(<ContactEditBasic silent />);

      const heading = screen.getByRole("heading", {
        level: 1,
        name: "Edit contact",
      });
      await expect.element(heading).toBeVisible();
      expect(heading.element().closest('[data-region="title"]')).not.toBeNull();
    });

    it("keeps the avatar tone of the record page", async () => {
      const screen = await renderLena("/contacts/1/show").screen;
      const onRecord = screen.getByText("LO", { exact: true }).first();
      await expect.element(onRecord).toBeVisible();
      const recordTone = toneOf(onRecord.element());

      await screen
        .getByRole("button", { name: "More contact actions" })
        .click();
      await screen.getByRole("menuitem", { name: "Edit contact" }).click();

      const inForm = screen
        .getByRole("button", { name: "Change" })
        .getByText("LO", { exact: true });
      await expect.element(inForm).toBeVisible();
      expect(toneOf(inForm.element())).toEqual(recordTone);
    });

    it("draws Practice with one down chevron and Account manager without a clear button", async () => {
      const screen = await renderLena("/contacts/1").screen;
      const practice = screen.getByRole("combobox", { name: "Practice" });
      const manager = screen.getByRole("combobox", { name: "Account manager" });
      await expect.element(practice).toHaveTextContent("Summit Ortho");
      await expect.element(manager).toHaveTextContent("Jane Doe");

      const icons = [...practice.element().querySelectorAll("svg")];
      const managerField = manager.element().closest('[role="group"]')!;

      expect(icons.map((icon) => icon.classList.item(1))).toEqual([
        "lucide-chevron-down",
      ]);
      expect(managerField.querySelectorAll("button")).toHaveLength(1);
    });

    it.each(["sales", "tags"])(
      "shows the tags beside Account manager when the %s answer last",
      async (resource) => {
        const screen = await renderLena("/contacts/1", {
          getList: answerLate(resource, LENA_DATA),
        }).screen;
        const manager = screen.getByRole("combobox", {
          name: "Account manager",
        });
        const tags = screen.getByRole("combobox", { name: "Tags" });
        await expect
          .element(tags)
          .toHaveTextContent("Owner operator, Colorado");
        await expect.element(manager).toHaveTextContent("Jane Doe");

        expect(tags.element().getBoundingClientRect().y).toBe(
          manager.element().getBoundingClientRect().y,
        );
      },
    );

    it("saves a changed set of tags", async () => {
      const { screen: rendering, update } = renderLena("/contacts/1");
      const screen = await rendering;
      const tags = screen.getByRole("combobox", { name: "Tags" });
      await expect.element(tags).toHaveTextContent("Owner operator, Colorado");

      await tags.click();
      await screen.getByRole("option", { name: "Referral" }).click();
      await screen.getByRole("option", { name: "Colorado" }).click();
      await userEvent.keyboard("{Escape}");
      await expect.element(tags).toHaveTextContent("Owner operator, Referral");
      await screen.getByRole("button", { name: "Save contact" }).click();
      await screen.getByLabelText("Close toast").click();

      await expect.poll(() => update.mock.calls.length).toBe(1);
      expect(update.mock.calls[0][1].data.tags).toEqual([2, 3]);
    });

    it("saves no owner after choosing Nobody as Account manager", async () => {
      const dataProvider = createDataProvider({
        db: createCrmDb(LENA_DATA),
        silent: true,
      });
      const screen = await render(
        <StoryWrapper
          silent
          initialEntries={["/contacts/1"]}
          dataProvider={dataProvider}
        >
          {null}
        </StoryWrapper>,
      );
      const manager = screen.getByRole("combobox", { name: "Account manager" });
      await expect.element(manager).toHaveTextContent("Jane Doe");

      await manager.click();
      await screen.getByRole("option", { name: "Nobody" }).click();
      await expect.element(manager).toHaveTextContent("Nobody");
      await screen.getByRole("button", { name: "Save contact" }).click();
      await screen.getByLabelText("Close toast").click();

      await expect
        .poll(
          async () =>
            (await dataProvider.getOne("contacts", { id: 1 })).data.sales_id,
        )
        .toBeNull();
    });

    it("says so when the tags cannot be loaded", async () => {
      const screen = await render(
        <ContactEditBasic
          silent
          dataProvider={{
            getList: async (resource) => {
              if (resource === "tags") throw new Error("synthetic failure");
              return { data: [], total: 0 };
            },
          }}
        />,
      );
      const tags = screen.getByRole("combobox", { name: "Tags" });

      await expect
        .element(tags, { timeout: 15_000 })
        .toHaveTextContent("Tags could not be loaded.");
      await expect.element(tags).toBeDisabled();
    });

    it("shows empty email and phone inputs when the contact has none", async () => {
      const screen = await render(<ContactEditBasic silent />);

      // The form should display one empty email placeholder input
      await expect
        .element(screen.getByPlaceholder("Email"))
        .toBeInTheDocument();

      // The form should display one empty phone placeholder input
      await expect
        .element(screen.getByPlaceholder("Phone number"))
        .toBeInTheDocument();
    });

    it("saves the picture picked by the user as the contact avatar", async () => {
      const updateMock = vi.fn().mockResolvedValue({ data: {} });
      const screen = await render(
        <ContactEditBasic silent dataProvider={{ update: updateMock }} />,
      );

      await screen.getByRole("button", { name: "Change" }).click();
      const dialog = screen.getByRole("dialog");
      await userEvent.upload(
        dialog.element().querySelector('input[type="file"]')!,
        await buildPicture(),
      );
      await dialog.getByRole("button", { name: "Update Image" }).click();
      await expect.element(dialog).not.toBeInTheDocument();

      await screen.getByRole("button", { name: "Save contact" }).click();
      await expect
        .poll(() => screen.getByText("Element updated"))
        .toBeInTheDocument();
      await screen.getByLabelText("Close toast").click();

      const { avatar } = updateMock.mock.calls[0][1].data;
      expect(avatar.title).toBe("ada.png");
      expect(avatar.src).toMatch(/^data:image\/png/);
      expect(avatar.rawFile).toBeInstanceOf(File);
    });

    it("does not submit empty email and phone entries", async () => {
      const updateMock = vi.fn().mockResolvedValue({ data: {} });
      const screen = await render(
        <ContactEditBasic
          silent
          dataProvider={{
            update: updateMock,
          }}
        />,
      );

      // Wait for the form to load
      await expect
        .element(screen.getByPlaceholder("Email"))
        .toBeInTheDocument();

      // Submit without filling anything
      await screen.getByRole("button", { name: "Save contact" }).click();
      await expect
        .poll(() => screen.getByText("Element updated"))
        .toBeInTheDocument();

      await screen.getByLabelText("Close toast").click();

      // Verify the transform cleaned up the empty arrays
      expect(updateMock).toBeCalledTimes(1);
      expect(updateMock).toBeCalledWith(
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
      const updateMock = vi.fn().mockResolvedValue({ data: {} });

      const screen = await render(
        <ContactEditBasic
          dataProvider={{
            update: updateMock,
          }}
          silent
        />,
      );

      // Wait for the form to load and fill in the email
      const emailInput = screen.getByPlaceholder("Email");
      await expect.element(emailInput).toBeInTheDocument();
      await emailInput.fill("ada@example.com");

      // Leave the phone input empty and submit
      await screen.getByRole("button", { name: "Save contact" }).click();
      await expect
        .poll(() => screen.getByText("Element updated"))
        .toBeInTheDocument();

      await screen.getByLabelText("Close toast").click();

      // Wait for the update call to complete
      await expect.poll(() => updateMock.mock.calls.length).toBe(1);

      expect(updateMock).toBeCalledTimes(1);

      expect(updateMock).toBeCalledWith(
        expect.anything(),
        expect.objectContaining({
          data: expect.objectContaining({
            email_jsonb: [{ email: "ada@example.com", type: "Work" }],
            phone_jsonb: null,
          }),
        }),
      );
    });

    it("preserves existing email and phone entries on edit", async () => {
      const updateMock = vi.fn().mockResolvedValue({ data: {} });
      const screen = await render(
        <ContactEditWithEmailsAndPhones
          silent
          dataProvider={{ update: updateMock }}
        />,
      );

      // Wait for existing values to appear
      const emailInput = screen.getByPlaceholder("Email");
      await expect.element(emailInput).toHaveValue("ada@example.com");

      const phoneInput = screen.getByPlaceholder("Phone number");
      await expect.element(phoneInput).toHaveValue("0123456789");

      // Submit without changes
      await screen.getByRole("button", { name: "Save contact" }).click();
      await expect
        .poll(() => screen.getByText("Element updated"))
        .toBeInTheDocument();

      await screen.getByLabelText("Close toast").click();

      // Wait for the update call to complete
      expect(updateMock).toBeCalledTimes(1);

      // Verify existing data is preserved through the transform
      expect(updateMock).toBeCalledWith(
        expect.anything(),
        expect.objectContaining({
          data: expect.objectContaining({
            email_jsonb: [{ email: "ada@example.com", type: "Work" }],
            phone_jsonb: [{ number: "0123456789", type: "Work" }],
          }),
        }),
      );
    });

    it("clears the email type from the keyboard and with the mouse", async () => {
      // Arrange: the email type select holds "Work", so its clear button is shown.
      const screen = await render(<ContactEditWithEmailsAndPhones silent />);
      await expect
        .element(screen.getByPlaceholder("Email"))
        .toHaveValue("ada@example.com");
      const clearButton = screen
        .getByRole("button", { name: "Clear value" })
        .first();
      await expect.element(clearButton).toBeInTheDocument();

      // Assert: it is a real button, reachable with a keyboard. It used to be a
      // div[role=button] nested inside the trigger, which no Tab could reach.
      const element = clearButton.element() as HTMLElement;
      expect(element.tagName).toBe("BUTTON");
      element.focus();
      expect(document.activeElement).toBe(element);

      // Act & assert: pressing it clears the value, so the button goes away with
      // it. While it sat inside the trigger, Base UI opened the select on the
      // mousedown and the popup swallowed the rest of the gesture instead.
      await clearButton.click();
      // assert on the element, not the locator: the phone row has a clear button
      // of its own, which the locator would resolve to once this one is gone.
      await expect.poll(() => element.isConnected).toBe(false);
      expect(document.querySelector('[data-slot="select-content"]')).toBeNull();
    });
  });
  describe("mobile", () => {
    beforeAll(() => {
      page.viewport(375, 667);
    });

    it("shows empty email and phone inputs when the contact has none on mobile", async () => {
      const screen = await render(<ContactEditMobileBasic silent />);

      await openEditSheet(screen);
      // The form should display one empty email placeholder input
      await expect
        .element(screen.getByPlaceholder("Email"))
        .toBeInTheDocument();

      // The form should display one empty phone placeholder input
      await expect
        .element(screen.getByPlaceholder("Phone number"))
        .toBeInTheDocument();
    });

    it("does not submit empty email and phone entries on mobile", async () => {
      const updateMock = vi.fn().mockResolvedValue({ data: {} });
      const screen = await render(
        <ContactEditMobileBasic
          silent
          dataProvider={{
            update: updateMock,
          }}
        />,
      );
      await openEditSheet(screen);

      // Wait for the form to load
      await expect
        .element(screen.getByPlaceholder("Email"))
        .toBeInTheDocument();

      // Submit without filling anything
      await screen.getByRole("button", { name: /^save$/i }).click();
      await expect.poll(() => updateMock.mock.calls.length).toBe(1);

      // Verify the transform cleaned up the empty arrays
      expect(updateMock).toBeCalledWith(
        expect.anything(),
        expect.objectContaining({
          data: expect.objectContaining({
            email_jsonb: null,
            phone_jsonb: null,
          }),
        }),
      );
    });

    it("submits only filled email and phone entries, stripping empty ones on mobile", async () => {
      const updateMock = vi.fn().mockResolvedValue({ data: {} });

      const screen = await render(
        <ContactEditMobileBasic
          dataProvider={{
            update: updateMock,
          }}
          silent
        />,
      );
      await openEditSheet(screen);

      // Wait for the edit sheet form to render before interacting
      const emailInput = screen.getByPlaceholder("Email");
      await expect.element(emailInput).toBeInTheDocument();
      await emailInput.fill("ada@example.com");

      // Leave the phone input empty and submit
      await screen.getByRole("button", { name: /^save$/i }).click();
      await expect.poll(() => updateMock.mock.calls.length).toBe(1);

      expect(updateMock).toBeCalledWith(
        expect.anything(),
        expect.objectContaining({
          data: expect.objectContaining({
            email_jsonb: [{ email: "ada@example.com", type: "Work" }],
            phone_jsonb: null,
          }),
        }),
      );
    });

    it("preserves existing email and phone entries on edit on mobile", async () => {
      const updateMock = vi.fn().mockResolvedValue({ data: {} });
      const screen = await render(
        <ContactEditMobileWithEmailsAndPhones
          silent
          dataProvider={{ update: updateMock }}
        />,
      );
      await openEditSheet(screen);

      // Wait for existing values to appear
      const emailInput = screen.getByPlaceholder("Email");
      await expect.element(emailInput).toHaveValue("ada@example.com");

      const phoneInput = screen.getByPlaceholder("Phone number");
      await expect.element(phoneInput).toHaveValue("0123456789");

      // Submit without changes
      await screen.getByRole("button", { name: /^save$/i }).click();
      await expect.poll(() => updateMock.mock.calls.length).toBe(1);

      // Verify existing data is preserved through the transform
      expect(updateMock).toBeCalledWith(
        expect.anything(),
        expect.objectContaining({
          data: expect.objectContaining({
            email_jsonb: [{ email: "ada@example.com", type: "Work" }],
            phone_jsonb: [{ number: "0123456789", type: "Work" }],
          }),
        }),
      );
    });
  });

  describe("with values longer than their column", () => {
    it.each([1440, 1280, 768])(
      "keeps the controls in their columns at %i px",
      async (width) => {
        await page.viewport(width, 800);
        await renderLongValues("/contacts/1");

        await expectControlsToFit();
      },
    );

    it("keeps the channel type in its narrow column", async () => {
      await page.viewport(1280, 800);
      const screen = await render(<ContactEditWithEmailsAndPhones silent />);
      const type = screen.getByRole("combobox").filter({ hasText: "Work" });
      await expect.element(type.first()).toBeVisible();

      const control = type.first().element();
      const column = control.closest('[data-slot="form-item"]')!;

      expect(control.getBoundingClientRect().right).toBe(
        column.getBoundingClientRect().right,
      );
    });

    it.each([390, 320])(
      "keeps the controls in the sheet without a sideways scroll at %i px",
      async (width) => {
        await page.viewport(width, 844);
        const screen = await renderLongValues("/contacts/1/show");
        await openEditSheet(screen);

        await expectControlsToFit();
        const scroller = screen
          .getByRole("combobox", { name: "Tags" })
          .element()
          .closest(".overflow-y-auto")!;
        expect(scroller.scrollWidth).toBe(scroller.clientWidth);
      },
    );
  });
});
