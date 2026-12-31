import { type DataProvider, type Identifier, memoryStore } from "ra-core";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { buildContact, StoryWrapper } from "@/test/StoryWrapper";
import {
  RECENT_CONTACTS_STORE_KEY,
  RECENT_PERIOD,
} from "../contacts/useRecentContacts";
import {
  type ContactImportSchema,
  useContactImport,
} from "../contacts/useContactImport";
import { Layout } from "../layout/Layout";
import { MobileLayout } from "../layout/MobileLayout";
import { usePapaParse } from "../misc/usePapaParse";
import type { Contact } from "../types";
import { Dashboard } from "./Dashboard";

const LONG_PRACTICE = "Front Range Orthopedics and Sports Medicine of Colorado";
const MIN_ROW_HEIGHT = 44;

const contacts = [
  ["Dana", "Ruiz", "Harborview Anesthesia"],
  ["Owen", "Blake", "Lakeside Emergency Group"],
  ["Priya", "Nair", "Clearpath RCM"],
  ["Marcus", "Webb", "Harborview Anesthesia"],
  ["Lena", "Ortiz", LONG_PRACTICE],
  ["Ada", "Lovelace", undefined],
].map(([first_name, last_name, company_name], index) =>
  buildContact({ id: index + 1, first_name, last_name, company_name }),
);

const viewsOf = (ids: Identifier[], viewedAt = Date.now()) =>
  ids.map((id) => ({ id, viewedAt }));

const ImportContacts = ({ csv }: { csv: string }) => {
  const processBatch = useContactImport();
  const { importer, parseCsv } = usePapaParse<ContactImportSchema>({
    processBatch,
  });
  return (
    <>
      <button onClick={() => parseCsv(new File([csv], "contacts.csv"))}>
        Import contacts
      </button>
      {importer.state === "complete" && (
        <p>{`${importer.importCount} imported, ${importer.errorCount} failed`}</p>
      )}
    </>
  );
};

const renderToday = ({
  views = [],
  getMany,
  layout = Layout,
  csv,
}: {
  csv?: string;
  views?: ReturnType<typeof viewsOf>;
  getMany?: DataProvider["getMany"];
  layout?: typeof Layout;
} = {}) =>
  render(
    <StoryWrapper
      routing="hash"
      layout={layout}
      data={{ contacts }}
      dataProvider={getMany && { getMany }}
      store={memoryStore({ [RECENT_CONTACTS_STORE_KEY]: views })}
    >
      <h1>Today page</h1>
      {csv && <ImportContacts csv={csv} />}
      <Dashboard />
    </StoryWrapper>,
  );

const openToday = async () => {
  window.location.hash = "#/";
  await expect
    .element(page.getByRole("heading", { name: "Today page" }))
    .toBeVisible();
};

const openContact = async (id: number) => {
  const { first_name, last_name } = contacts[id - 1];
  window.location.hash = `#/contacts/${id}/show`;
  await expect
    .element(page.getByRole("heading", { name: `${first_name} ${last_name}` }))
    .toBeVisible();
};

const section = () => page.getByRole("region", { name: "Today tools" });
const rows = () => section().getByRole("link");
const rowTargets = () =>
  rows()
    .elements()
    .map((row) => row.getAttribute("href"));
const targetsOf = (ids: number[]) => ids.map((id) => `#/contacts/${id}/show`);
const heightOf = (element: Element) => element.getBoundingClientRect().height;

describe("RecentlyOpened", () => {
  beforeEach(async () => {
    await page.viewport(1440, 960);
    window.location.hash = "#/";
    return () => {
      window.location.hash = "";
    };
  });

  it.each([
    ["no contact was opened", []],
    [
      "the last visit is over a day old",
      viewsOf([1], Date.now() - RECENT_PERIOD - 1000),
    ],
  ])("shows no section when %s", async (_, views) => {
    await renderToday({ views });

    await expect
      .element(page.getByRole("link", { name: "Add note" }))
      .toBeVisible();
    await expect.element(section()).not.toBeInTheDocument();
  });

  it("lists the five contacts opened last, newest first, and moves one opened again to the top", async () => {
    await renderToday();
    for (const id of [6, 1, 2, 3, 4, 5]) await openContact(id);

    await openToday();

    await expect
      .element(section().getByRole("heading", { name: "Recently opened" }))
      .toBeVisible();
    await expect.poll(rowTargets).toEqual(targetsOf([5, 4, 3, 2, 1]));

    await rows().nth(2).click();
    await expect
      .element(page.getByRole("heading", { name: "Priya Nair" }))
      .toBeVisible();
    await expect.element(section()).not.toBeInTheDocument();
    await openToday();

    await expect.poll(rowTargets).toEqual(targetsOf([3, 5, 4, 2, 1]));
  });

  it("shows each contact's initials, name and practice in a row at least 44 px high", async () => {
    await renderToday({ views: viewsOf([5, 6]) });

    await expect
      .element(rows().nth(0))
      .toHaveTextContent(`LOLena Ortiz${LONG_PRACTICE}`);
    await expect.element(rows().nth(1)).toHaveTextContent("ALAda Lovelace");
    for (const row of rows().elements())
      expect(heightOf(row)).toBeGreaterThanOrEqual(MIN_ROW_HEIGHT);
  });

  it.each([
    ["last", { first_name: "Ada", last_name: null }, "Ada"],
    ["first", { first_name: null, last_name: "Lovelace" }, "Lovelace"],
  ])(
    "shows only the known name of a contact with no %s name",
    async (_, names, shown) => {
      const contact = { ...contacts[0], ...names } as unknown as Contact;
      await renderToday({
        views: viewsOf([contact.id]),
        getMany: (async () => ({ data: [contact] })) as DataProvider["getMany"],
      });

      await expect
        .element(section().getByText(shown, { exact: true }))
        .toBeVisible();
      await expect
        .element(rows())
        .toHaveAccessibleName(`${shown} ${contact.company_name}`);
    },
  );

  it("labels an imported contact that has only an email with its record number", async () => {
    await renderToday({
      csv: "first_name,last_name,email_work\n,,fixture@example.invalid",
    });
    await page.getByRole("button", { name: "Import contacts" }).click();
    await expect.element(page.getByText("1 imported, 0 failed")).toBeVisible();
    const id = contacts.length + 1;
    window.location.hash = `#/contacts/${id}/show`;
    await expect
      .element(page.getByText("fixture@example.invalid"))
      .toBeVisible();

    await openToday();

    await expect.poll(rowTargets).toEqual(targetsOf([id]));
    await expect.element(rows()).toHaveAccessibleName(`Contact #${id}`);
    await expect
      .element(section().getByText(`Contact #${id}`, { exact: true }))
      .toBeVisible();
  });

  it.each([
    ["no practice", { company_name: undefined }, "Contact #1"],
    [
      "a practice",
      { company_name: "Clearpath RCM" },
      "Contact #1 Clearpath RCM",
    ],
    [
      "blank names",
      { first_name: " ", last_name: " ", company_name: undefined },
      "Contact #1",
    ],
  ])(
    "labels a nameless contact with %s by its record number",
    async (_, fields, label) => {
      const contact = {
        ...contacts[0],
        first_name: null,
        last_name: null,
        ...fields,
      } as unknown as Contact;
      await renderToday({
        views: viewsOf([contact.id]),
        getMany: (async () => ({ data: [contact] })) as DataProvider["getMany"],
      });

      await expect
        .element(section().getByText("Contact #1", { exact: true }))
        .toBeVisible();
      await expect.element(rows()).toHaveAccessibleName(label);
    },
  );

  it("cuts a long practice with an ellipsis on one line", async () => {
    await renderToday({ views: viewsOf([5, 1]) });
    const practice = section().getByText(LONG_PRACTICE);
    await expect.element(practice).toBeVisible();

    const element = practice.element();

    expect(element.scrollWidth).toBeGreaterThan(element.clientWidth);
    expect(getComputedStyle(element).textOverflow).toBe("ellipsis");
    expect(heightOf(rows().nth(0).element())).toBe(
      heightOf(rows().nth(1).element()),
    );
  });

  it("leaves out a deleted contact and keeps the order of the others", async () => {
    await renderToday({ views: viewsOf([4, 99, 2]) });

    await expect.poll(rowTargets).toEqual(targetsOf([4, 2]));
  });

  it("shows no section when every opened contact was deleted", async () => {
    await renderToday({ views: viewsOf([98, 99]) });

    await expect
      .element(page.getByRole("link", { name: "Add note" }))
      .toBeVisible();
    await expect.element(section()).not.toBeInTheDocument();
  });

  it("holds the place of each contact with a row of the same height while they load", async () => {
    let answer = () => {};
    const getMany = () =>
      new Promise((resolve) => {
        answer = () => resolve({ data: [contacts[0], contacts[1]] });
      });
    await renderToday({
      views: viewsOf([2, 1]),
      getMany: getMany as DataProvider["getMany"],
    });
    const status = section().getByRole("status", {
      name: "Loading recently opened contacts",
    });
    await expect.element(status).toBeVisible();
    const placeholderHeights = [...status.element().children].map(heightOf);

    answer();

    await expect.poll(rowTargets).toEqual(targetsOf([2, 1]));
    await expect.element(status).not.toBeInTheDocument();
    expect(rows().elements().map(heightOf)).toEqual(placeholderHeights);
  });

  it("removes the section when the contacts fail to load", async () => {
    let fail = () => {};
    const getMany = () =>
      new Promise<never>((_, reject) => {
        fail = () => reject(new Error("Contacts are unavailable"));
      });
    await renderToday({ views: viewsOf([1]), getMany });
    await expect.element(section()).toBeVisible();

    fail();

    await expect.element(section()).not.toBeInTheDocument();
  });

  it("shows no section in the phone layout", async () => {
    await renderToday({ views: viewsOf([1]), layout: MobileLayout });

    await expect
      .element(page.getByRole("link", { name: "Add note" }))
      .toBeVisible();
    await expect.element(section()).not.toBeInTheDocument();
  });
});
