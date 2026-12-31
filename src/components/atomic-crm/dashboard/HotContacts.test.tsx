import { useQueryClient } from "@tanstack/react-query";
import type { GetListParams } from "ra-core";
import type { ReactNode } from "react";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import { buildContact, createCrmDb, StoryWrapper } from "@/test/StoryWrapper";
import { i18nProvider } from "../providers/commons/i18nProvider";
import { createDataProvider } from "../providers/fakerest";
import type { Contact } from "../types";
import { HotContacts } from "./HotContacts";

const VIEWER_ID = 0;
const TEAMMATE_ID = 1;

const hotContact = (id: number, name: string, overrides = {}) =>
  buildContact({
    id,
    first_name: name,
    last_name: "Test",
    status: "hot",
    sales_id: VIEWER_ID,
    title: "Director",
    company_name: "Summit Ortho",
    last_seen: `2026-12-${10 + id}T09:00:00.000Z`,
    ...overrides,
  });

const createServer = (contacts: Contact[]) => {
  const { getList } = createDataProvider({
    db: createCrmDb({ contacts }),
    silent: true,
  });
  const readContacts = vi.fn((params: GetListParams) =>
    getList("contacts", params),
  );
  const dataProvider = {
    getList: (resource: string, params: GetListParams) =>
      resource === "contacts"
        ? readContacts(params)
        : getList(resource, params),
  };
  return { readContacts, dataProvider: dataProvider as never };
};

const WithoutQueryRetries = ({ children }: { children: ReactNode }) => {
  const queryClient = useQueryClient();
  const defaults = queryClient.getDefaultOptions();
  queryClient.setDefaultOptions({
    ...defaults,
    queries: { ...defaults.queries, retry: false },
  });
  return children;
};

const renderCard = ({ dataProvider }: ReturnType<typeof createServer>) =>
  render(
    <StoryWrapper dataProvider={dataProvider} i18nProvider={i18nProvider}>
      <WithoutQueryRetries>
        <HotContacts />
      </WithoutQueryRetries>
    </StoryWrapper>,
  );

const card = () =>
  document.querySelector<HTMLElement>('[data-region="hot-contacts"]')!;
const rows = () =>
  [...card().querySelectorAll<HTMLElement>('a[href$="/show"]')].map((row) => [
    row.getAttribute("href"),
    ...row.innerText.split("\n").slice(1),
  ]);
const loadError = () => page.getByText("Hot contacts could not be loaded.");

afterEach(async () => {
  await i18nProvider.changeLocale("en");
});

describe("HotContacts", () => {
  it("shows the viewer's three newest hot contacts with title at company", async () => {
    await renderCard(
      createServer([
        hotContact(1, "Oldest"),
        hotContact(2, "Third", { title: "", company_name: "Clearpath RCM" }),
        hotContact(4, "Newest"),
        hotContact(3, "Second", { company_name: undefined }),
      ]),
    );

    await expect.poll(rows).toEqual([
      ["/contacts/4/show", "Newest Test", "Director at Summit Ortho"],
      ["/contacts/3/show", "Second Test", "Director"],
      ["/contacts/2/show", "Third Test", "Clearpath RCM"],
    ]);
    await expect
      .element(page.getByRole("heading", { level: 2, name: "Hot contacts" }))
      .toBeVisible();
  });

  it("leaves out contacts of teammates and contacts that are not hot", async () => {
    await renderCard(
      createServer([
        hotContact(1, "Mine"),
        hotContact(2, "Teammate", { sales_id: TEAMMATE_ID }),
        hotContact(3, "Warm", { status: "warm" }),
      ]),
    );

    await expect
      .poll(rows)
      .toEqual([["/contacts/1/show", "Mine Test", "Director at Summit Ortho"]]);
  });

  it("links See all to the hot contacts", async () => {
    await renderCard(createServer([hotContact(1, "Mine")]));

    const link = page.getByRole("link", { name: "See all" });
    await expect.element(link).toBeVisible();

    const { pathname, searchParams } = new URL(
      link.element().getAttribute("href")!,
      window.location.origin,
    );
    expect(pathname).toBe("/contacts");
    expect(JSON.parse(searchParams.get("filter")!)).toEqual({ status: "hot" });
  });

  it("says when there are no hot contacts, with the link that fixes it", async () => {
    await renderCard(createServer([]));

    await expect
      .element(page.getByText(/^No hot contacts yet\./))
      .toBeVisible();
    await expect
      .element(page.getByRole("link", { name: "Open contacts" }))
      .toHaveAttribute("href", "/contacts");
  });

  it("shows placeholder rows while the contacts load", async () => {
    const server = createServer([]);
    server.readContacts.mockReturnValue(new Promise(() => {}));

    await renderCard(server);

    await expect
      .element(page.getByRole("status", { name: "Loading hot contacts" }))
      .toHaveAttribute("aria-busy", "true");
  });

  it("loads the contacts again with Retry and keeps the keyboard focus in the card", async () => {
    const contacts = [hotContact(1, "Mine")];
    const server = createServer(contacts);
    server.readContacts.mockRejectedValue(new Error("offline"));
    await renderCard(server);
    await expect.element(loadError()).toBeVisible();

    server.readContacts.mockReset();
    server.readContacts.mockImplementation(createServer(contacts).readContacts);
    page.getByRole("button", { name: "Retry" }).element().focus();
    await userEvent.keyboard("{Enter}");

    await expect.poll(rows).toHaveLength(1);
    await expect.element(loadError()).not.toBeInTheDocument();
    expect(card().contains(document.activeElement)).toBe(true);
  });

  it.each([320, 768, 1440, 1920])(
    "never scrolls sideways at %i px",
    async (width) => {
      await page.viewport(width, 800);

      await renderCard(
        createServer([hotContact(1, "Long".repeat(40), { title: "" })]),
      );

      await expect.poll(rows).toHaveLength(1);
      const { scrollWidth, clientWidth } = document.documentElement;
      expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
    },
  );

  it("speaks French", async () => {
    await i18nProvider.changeLocale("fr");

    await renderCard(createServer([hotContact(1, "Mine")]));

    await expect
      .element(page.getByRole("heading", { name: "Contacts chauds" }))
      .toBeVisible();
    await expect
      .poll(() => rows()[0]?.at(-1))
      .toBe("Director chez Summit Ortho");
  });
});
