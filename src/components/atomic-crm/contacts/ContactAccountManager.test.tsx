import type { DataProvider } from "ra-core";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";

import { createDataProvider } from "@/components/atomic-crm/providers/fakerest";
import {
  buildContact,
  buildSale,
  createCrmDb,
  StoryWrapper,
} from "@/test/StoryWrapper";
import type { Contact } from "../types";

const ME = 0;
const MARIE = 1;
const MY_CONTACTS = `/contacts?filter=${encodeURIComponent('{"sales_id":0}')}`;

const createProvider = (contact: Partial<Contact>) =>
  createDataProvider({
    db: createCrmDb({
      contacts: [buildContact({ id: 1, ...contact })],
      sales: [
        buildSale({ id: ME }),
        buildSale({
          id: MARIE,
          first_name: "Marie",
          last_name: "Curie",
          user_id: "1",
        }),
      ],
    }),
    silent: true,
  });

const open = (path: string, dataProvider: DataProvider) =>
  render(
    <StoryWrapper dataProvider={dataProvider as never} initialEntries={[path]}>
      {null}
    </StoryWrapper>,
  );

const readOwner = async (dataProvider: DataProvider) =>
  (await dataProvider.getOne<Contact>("contacts", { id: 1 })).data.sales_id;

describe.each([
  { device: "desktop", width: 1280, path: "/contacts/1/show" },
  { device: "phone", width: 390, path: "/contacts/1/show?tab=details" },
])("account manager on the $device contact page", ({ width, path }) => {
  beforeEach(async () => {
    await page.viewport(width, 844);
    return async () => {
      vi.restoreAllMocks();
      await page.viewport(1280, 800);
    };
  });

  const ownerMenu = (screen: Awaited<ReturnType<typeof open>>, name: string) =>
    screen.getByRole("button", { name: `Change account manager: ${name}` });

  it("assigns an unowned contact to me and lists it under Me", async () => {
    const dataProvider = createProvider({ sales_id: null });
    const screen = await open(path, dataProvider);
    await expect.element(ownerMenu(screen, "Nobody")).toBeVisible();

    await screen.getByRole("button", { name: "Assign to me" }).click();

    await expect
      .element(ownerMenu(screen, "Jane Doe"))
      .toHaveTextContent("Jane Doe");
    await expect
      .element(screen.getByRole("button", { name: "Assign to me" }))
      .not.toBeInTheDocument();
    await expect.element(ownerMenu(screen, "Jane Doe")).toHaveFocus();
    await screen.unmount();
    const reloaded = await open(MY_CONTACTS, dataProvider);
    await expect.element(reloaded.getByText("Ada Lovelace")).toBeVisible();
  });

  it("gives the contact to a teammate, then to nobody, from the menu", async () => {
    const dataProvider = createProvider({ sales_id: ME });
    const screen = await open(path, dataProvider);

    await ownerMenu(screen, "Jane Doe").click();
    await screen.getByRole("menuitem", { name: "Marie Curie" }).click();
    await expect.element(ownerMenu(screen, "Marie Curie")).toBeVisible();
    expect(await readOwner(dataProvider)).toBe(MARIE);

    await ownerMenu(screen, "Marie Curie").click();
    await screen.getByRole("menuitem", { name: "Nobody" }).click();
    await expect.element(ownerMenu(screen, "Nobody")).toBeVisible();
    expect(await readOwner(dataProvider)).toBeNull();
  });

  it("says so and keeps the owner when the change fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const dataProvider = createProvider({ sales_id: MARIE });
    const screen = await open(path, {
      ...dataProvider,
      update: () => Promise.reject(new Error("Synthetic failure")),
    });

    await screen.getByRole("button", { name: "Assign to me" }).click();

    await expect
      .element(
        screen.getByText(
          "The account manager could not be changed. Try again.",
        ),
      )
      .toBeInTheDocument();
    await expect.element(ownerMenu(screen, "Marie Curie")).toBeVisible();
  });
});
