import { useDataProvider, type DataProvider } from "ra-core";
import { render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";

import { buildCompany, buildContact, StoryWrapper } from "@/test/StoryWrapper";
import type { Activity, Company, Contact, ContactNote } from "../types";

const EXISTING_NOTE: ContactNote = {
  id: 7,
  contact_id: 1,
  text: "Met at the fair",
  date: "2025-01-01T10:00:00.000Z",
  sales_id: 0,
  status: "warm",
  attachments: [],
};

const OPENED_AT = new Date("2026-12-30T10:16:10.000Z");

const renderContact = async ({
  contact = {},
  companies = [],
  notes = [],
}: {
  contact?: Partial<Contact>;
  companies?: Company[];
  notes?: ContactNote[];
} = {}) => {
  let dataProvider: DataProvider | null = null;
  const DataProviderListener = () => {
    dataProvider = useDataProvider();
    return null;
  };
  const { container } = await render(
    <StoryWrapper
      data={{
        contacts: [buildContact({ id: 1, status: "hot", ...contact })],
        companies,
        contact_notes: notes,
      }}
      initialEntries={["/contacts/1/show"]}
      layout={({ children }) => (
        <>
          <DataProviderListener />
          {children}
        </>
      )}
    >
      {null}
    </StoryWrapper>,
  );
  const saveButton = page.getByRole("button", { name: "Save note" });
  await expect.element(saveButton).toBeVisible();
  const readNotes = async () => {
    const { data } = await dataProvider!.getList<ContactNote>("contact_notes", {
      filter: { contact_id: 1 },
      pagination: { page: 1, perPage: 10 },
      sort: { field: "id", order: "DESC" },
    });
    return data;
  };
  const readContact = async () =>
    (await dataProvider!.getOne<Contact>("contacts", { id: 1 })).data;
  const readActivity = async () => {
    const { data } = await dataProvider!.getList<Activity>("activity_log", {
      pagination: { page: 1, perPage: 10 },
      sort: { field: "date", order: "DESC" },
    });
    return data.map(({ type, date }) => ({ type, date }));
  };
  return {
    container,
    text: page.getByRole("textbox", { name: "Add a note" }),
    // The header's button has "Status:" in its aria-label only, not in its text.
    noteStatus: (label: string) =>
      page.getByRole("button").filter({ hasText: `Status: ${label}` }),
    saveButton,
    readNotes,
    readContact,
    readActivity,
  };
};

const chooseHeaderStatus = async (from: string, to: string) => {
  await page
    .getByRole("button", { name: `Status: ${from}` })
    .first()
    .click();
  await page.getByRole("menuitemradio", { name: to }).click();
};

describe("contact note composer", () => {
  beforeEach(async () => {
    await page.viewport(1440, 1220);
  });

  it("saves a note with the chosen status, lists it and clears the text", async () => {
    const { text, noteStatus, saveButton, readNotes, readContact } =
      await renderContact();

    await text.fill("Call after the holidays");
    await noteStatus("Hot").click();
    await page.getByRole("menuitemradio", { name: "Warm" }).click();
    await saveButton.click();

    await expect.element(page.getByText("Note added")).toBeVisible();
    await expect
      .element(page.getByText("Call after the holidays"))
      .toBeVisible();
    await expect.element(text).toHaveValue("");
    await expect.element(noteStatus("Warm")).toBeVisible();
    expect(await readNotes()).toMatchObject([
      {
        contact_id: 1,
        sales_id: 0,
        status: "warm",
        text: "Call after the holidays",
      },
    ]);
    await expect.poll(async () => (await readContact()).status).toBe("warm");
  });

  describe("with a fixed clock", () => {
    beforeEach(() => {
      vi.useFakeTimers({ now: OPENED_AT, toFake: ["Date"] });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("puts each saved note above what happened before it, even in the same minute", async () => {
      const { text, saveButton, readActivity } = await renderContact({
        contact: { company_id: 1, first_seen: "2026-12-30T10:16:05.000Z" },
        companies: [
          buildCompany({
            id: 1,
            sales_id: 0,
            created_at: "2026-12-30T10:16:04.000Z",
          }),
        ],
      });

      vi.setSystemTime("2026-12-30T10:16:40.000Z");
      await text.fill("First note");
      await saveButton.click();
      await expect.element(text).toHaveValue("");
      vi.setSystemTime("2026-12-30T10:18:20.000Z");
      await text.fill("Second note");
      await saveButton.click();
      await expect.element(text).toHaveValue("");

      await expect.poll(readActivity).toEqual([
        { type: "contactNote.created", date: "2026-12-30T10:18:20.000Z" },
        { type: "contactNote.created", date: "2026-12-30T10:16:40.000Z" },
        { type: "contact.created", date: "2026-12-30T10:16:05.000Z" },
        { type: "company.created", date: "2026-12-30T10:16:04.000Z" },
      ]);
    });
  });

  it("reverts a draft status to None without giving the contact a status", async () => {
    const { text, noteStatus, saveButton, readNotes, readContact } =
      await renderContact({ contact: { status: undefined } });

    await text.fill("Only a draft");
    await noteStatus("None").click();
    await page.getByRole("menuitemradio", { name: "Hot" }).click();
    await noteStatus("Hot").click();
    await page.getByRole("menuitemradio", { name: "None" }).click();

    await expect.element(noteStatus("None")).toBeVisible();
    await expect.element(text).toHaveValue("Only a draft");

    await saveButton.click();

    await expect.element(page.getByText("Note added")).toBeVisible();
    const [note] = await readNotes();
    expect(note.text).toBe("Only a draft");
    expect(note.status).toBeFalsy();
    await expect
      .poll(async () => (await readContact()).last_seen)
      .not.toBe(buildContact({}).last_seen);
    expect((await readContact()).status).toBeFalsy();
  });

  it("clears the contact's status when a note is saved with None", async () => {
    const { text, noteStatus, saveButton, readContact } = await renderContact();

    await text.fill("No longer interested");
    await noteStatus("Hot").click();
    await page.getByRole("menuitemradio", { name: "None" }).click();
    await saveButton.click();

    await expect.poll(async () => (await readContact()).status).toBeFalsy();
    await expect.element(noteStatus("None")).toBeVisible();
  });

  it("adds a note with the contact's status above the earlier one", async () => {
    const { container, text, saveButton, readNotes } = await renderContact({
      notes: [EXISTING_NOTE],
    });
    await expect.element(page.getByText("Met at the fair")).toBeVisible();

    await text.fill("Second note");
    await saveButton.click();

    await expect.element(page.getByText("Second note")).toBeVisible();
    expect(container.textContent).toMatch(/Second note.*Met at the fair/);
    expect((await readNotes())[0].status).toBe("hot");
  });

  it("refuses a note of only spaces", async () => {
    const { text, saveButton, readNotes } = await renderContact();

    await text.fill("   ");
    await saveButton.click();

    await expect
      .element(page.getByText("A note or an attachment is required"))
      .toBeVisible();
    await expect.element(text).toHaveAttribute("aria-invalid", "true");
    expect(await readNotes()).toEqual([]);
  });

  it("saves an attached file without a text, then hides the file field", async () => {
    const { saveButton, readNotes } = await renderContact();
    const attach = page.getByRole("button", { name: "Attach a file" });
    const field = page.getByLabelText("Attachments");
    await expect.element(field).not.toBeInTheDocument();

    await attach.click();
    await userEvent.upload(
      field,
      new File(["Synthetic"], "agenda.txt", { type: "text/plain" }),
    );
    await expect.element(page.getByText("agenda.txt")).toBeVisible();
    await saveButton.click();

    await expect.element(page.getByText("Note added")).toBeVisible();
    await expect.element(field).not.toBeInTheDocument();
    expect(await readNotes()).toMatchObject([
      { attachments: [{ title: "agenda.txt" }] },
    ]);
  });

  it("follows the contact's status without losing the typed text", async () => {
    const { text, noteStatus } = await renderContact();
    await text.fill("Half a sentence");

    await chooseHeaderStatus("Hot", "Warm");
    await expect.element(noteStatus("Warm")).toBeVisible();
    await expect.element(text).toHaveValue("Half a sentence");

    await chooseHeaderStatus("Warm", "None");
    await expect.element(noteStatus("None")).toBeVisible();
  });

  it.each([768, 1024, 1180, 1440, 1920])(
    "shows the record %i px wide without scrolling sideways",
    async (width) => {
      await page.viewport(width, 1220);

      await renderContact({
        contact: {
          email_jsonb: [
            {
              email: `${"long.synthetic.address.".repeat(3)}@example.com`,
              type: "Work",
            },
          ],
        },
        notes: [EXISTING_NOTE],
      });
      await expect.element(page.getByText("Met at the fair")).toBeVisible();

      const { scrollWidth, clientWidth } = document.documentElement;
      expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
    },
  );
});
