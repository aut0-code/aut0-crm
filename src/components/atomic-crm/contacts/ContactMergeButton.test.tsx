import type { DataProvider, GetListParams } from "ra-core";
import { useLocation } from "react-router";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";

import { createDataProvider } from "@/components/atomic-crm/providers/fakerest";
import { buildContact, createCrmDb, StoryWrapper } from "@/test/StoryWrapper";

const subject = buildContact({
  id: 11,
  first_name: "Red",
  last_name: "Subject",
  title: "Current",
  email_jsonb: [{ email: "red@example.com", type: "Work" }],
});
const blueTarget = buildContact({
  id: 12,
  first_name: "Blue",
  last_name: "Target",
  title: "Other",
  email_jsonb: [],
});
const match = buildContact({
  id: 13,
  first_name: "Red",
  last_name: "Subject",
  title: "Match",
  email_jsonb: [],
});

const isMatchSearch = (resource: string, { filter }: GetListParams) =>
  resource === "contacts" && filter?.first_name === "Red";

/** Keeps the search for contacts of the same name pending until told to answer. */
const holdMatches = () => {
  let release = () => {};
  const matches = new Promise<{ data: unknown[]; total: number }>((resolve) => {
    release = () => resolve({ data: [match], total: 1 });
  });
  return {
    getMatches: () => matches,
    showMatches: async () => {
      release();
      await matches;
      // The page renders the answer a frame later.
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
    },
  };
};

describe("ContactMergeDialog", () => {
  beforeEach(() => page.viewport(1280, 800));

  const renderContact = async ({
    contacts = [subject, blueTarget, match],
    path = "/contacts/11/show",
    getMatches,
  }: {
    contacts?: (typeof subject)[];
    path?: string;
    getMatches?: () => Promise<{ data: unknown[]; total: number }>;
  } = {}) => {
    const dataProvider = createDataProvider({
      db: createCrmDb({ contacts }),
      silent: true,
    });
    const getList = ((resource: string, params: GetListParams) =>
      getMatches && isMatchSearch(resource, params)
        ? getMatches()
        : dataProvider.getList(
            resource,
            params,
          )) as typeof dataProvider.getList;
    const screen = await render(
      <StoryWrapper
        dataProvider={{ ...dataProvider, getList }}
        initialEntries={[path]}
        layout={({ children }) => (
          <>
            <output data-testid="location">
              <CurrentPath />
            </output>
            {children}
          </>
        )}
      >
        {null}
      </StoryWrapper>,
    );
    const dialog = screen.getByRole("dialog", { name: "Merge Contact" });
    const target = dialog.getByRole("combobox");
    const confirm = dialog.getByRole("button", { name: "Merge Contacts" });
    const openDialog = async () => {
      if (path.endsWith("/show")) {
        await screen
          .getByRole("button", { name: "More contact actions" })
          .click();
        await screen
          .getByRole("menuitem", { name: "Merge with another contact" })
          .click();
      } else {
        await screen
          .getByRole("button", { name: "Merge with another contact" })
          .click();
      }
      await expect.element(dialog).toBeVisible();
    };
    const chooseBlueTarget = async () => {
      await target.click();
      await screen.getByRole("option", { name: /Blue Target/ }).click();
      await expect.element(target).toMatchTextContent("Blue Target");
    };
    const cancel = async () => {
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect.element(dialog).not.toBeInTheDocument();
    };
    return {
      screen,
      dataProvider,
      target,
      confirm,
      openDialog,
      chooseBlueTarget,
      cancel,
    };
  };

  /** The merge moves the red address, so it tells which contact was kept. */
  const getEmails = async (dataProvider: DataProvider) => {
    const { data } = await dataProvider.getList("contacts", {
      filter: {},
      pagination: { page: 1, perPage: 10 },
      sort: { field: "id", order: "ASC" },
    });
    return Object.fromEntries(
      data.map(({ id, email_jsonb }) => [
        id,
        email_jsonb.map(({ email }: { email: string }) => email),
      ]),
    );
  };

  it("merges into the contact chosen in the selector", async () => {
    const { screen, dataProvider, confirm, openDialog, chooseBlueTarget } =
      await renderContact();
    await openDialog();
    await chooseBlueTarget();

    await confirm.click();

    await expect
      .element(screen.getByTestId("location"))
      .toHaveTextContent("/contacts/12/show");
    expect(await getEmails(dataProvider)).toEqual({
      12: ["red@example.com"],
      13: [],
    });
  });

  it.each(["/contacts/11/show", "/contacts/11"])(
    "merges into the match shown after a cancelled choice, from %s",
    async (path) => {
      const {
        screen,
        dataProvider,
        target,
        confirm,
        openDialog,
        chooseBlueTarget,
        cancel,
      } = await renderContact({ path });
      await openDialog();
      await chooseBlueTarget();
      await cancel();
      await openDialog();
      await expect.element(target).toMatchTextContent("Match");

      await confirm.click();

      await expect
        .element(screen.getByTestId("location"))
        .toHaveTextContent("/contacts/13/show");
      expect(await getEmails(dataProvider)).toEqual({
        12: [],
        13: ["red@example.com"],
      });
    },
  );

  it("forgets a cancelled choice when no contact matches", async () => {
    const { target, confirm, openDialog, chooseBlueTarget, cancel } =
      await renderContact({ contacts: [subject, blueTarget] });
    await openDialog();
    await chooseBlueTarget();
    await cancel();

    await openDialog();

    await expect.element(target).toMatchTextContent("Search");
    await expect.element(confirm).toBeDisabled();
  });

  it("keeps the chosen contact when a match is found later", async () => {
    const { getMatches, showMatches } = holdMatches();
    const {
      screen,
      dataProvider,
      target,
      confirm,
      openDialog,
      chooseBlueTarget,
    } = await renderContact({ getMatches });
    await openDialog();
    await chooseBlueTarget();
    await showMatches();
    await expect.element(target).toMatchTextContent("Blue Target");

    await confirm.click();

    await expect
      .element(screen.getByTestId("location"))
      .toHaveTextContent("/contacts/12/show");
    expect(await getEmails(dataProvider)).toEqual({
      12: ["red@example.com"],
      13: [],
    });
  });

  it("cannot confirm a match that the selector cannot show", async () => {
    const { getMatches, showMatches } = holdMatches();
    const { target, confirm, openDialog } = await renderContact({
      contacts: [subject, blueTarget],
      getMatches,
    });
    await openDialog();

    await showMatches();

    await expect.element(target).toMatchTextContent("Search");
    await expect.element(confirm).toBeDisabled();
  });
});

const CurrentPath = () => useLocation().pathname;
