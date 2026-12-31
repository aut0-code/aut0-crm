import { memoryStore, type DataProvider } from "ra-core";
import { render } from "vitest-browser-react";

import {
  StoryWrapper,
  buildCompany,
  buildContact,
  buildDeal,
  createCrmDb,
} from "@/test/StoryWrapper";

import { createDataProvider } from "../providers/fakerest";
import { CONFIGURATION_STORE_KEY } from "../root/ConfigurationContext";
import { defaultConfiguration } from "../root/defaultConfiguration";
import type { Contact } from "../types";

vi.hoisted(() => {
  window._atomicCrmConfig = {
    supabaseUrl: "http://localhost:54321",
    supabasePublishableKey: "test-key",
  };
});

const avery = buildContact({ id: 1, first_name: "Avery", last_name: "Doctor" });
const blake = buildContact({ id: 2, first_name: "Blake", last_name: "Doctor" });

let roster = [avery, blake];
let openDeals: { id: number }[] = [];
let refusal: string | null = null;
let linkRequests: Record<string, unknown>[] = [];
let heldLink: Promise<void> | null = null;
let onStageMove = async () => {};

const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const fakePostgrest = async (input: RequestInfo | URL, init?: RequestInit) => {
  const { pathname } = new URL(String(input));
  if (pathname.endsWith("/rpc/link_deal_participant")) {
    linkRequests = [...linkRequests, JSON.parse(String(init?.body))];
    await heldLink;
    return refusal
      ? reply(400, { code: "22023", message: "raw error", hint: refusal })
      : reply(200, [{ deal_id: 1, replayed: false }]);
  }
  if (pathname.endsWith("/rpc/move_deal_stage")) await onStageMove();
  if (pathname.endsWith("/contacts_summary")) return reply(200, roster);
  if (pathname.endsWith("/deals")) return reply(200, openDeals);
  return reply(200, []);
};

const renderDeal = (overrides: Parameters<typeof buildDeal>[0] = {}) =>
  render(
    <StoryWrapper
      data={{
        companies: [buildCompany()],
        contacts: [avery, blake],
        deals: [buildDeal({ contact_ids: [1], ...overrides })],
      }}
      initialEntries={["/deals/1/show"]}
    >
      {null}
    </StoryWrapper>,
  );

type Screen = Awaited<ReturnType<typeof renderDeal>>;

const participantsOf = (screen: Screen) =>
  screen.getByRole("region", { name: "Participants" });

const addButton = (screen: Screen) =>
  screen.getByRole("button", { name: "Add", exact: true });

const addBlake = async (screen: Screen) => {
  await addButton(screen).click();
  await screen
    .getByRole("combobox", { name: "Add someone from this practice" })
    .click();
  await screen.getByRole("option", { name: "Blake Doctor" }).click();
  await screen.getByRole("button", { name: "Add participant" }).click();
};

beforeEach(() => {
  roster = [avery, blake];
  openDeals = [];
  refusal = null;
  linkRequests = [];
  heldLink = null;
  onStageMove = async () => {};
  vi.stubGlobal("fetch", fakePostgrest);
  return () => vi.unstubAllGlobals();
});

const CONFIGURATION = {
  ...defaultConfiguration,
  noteStatuses: [
    { value: "hot", label: "Hot", color: "#e88b7d" },
    { value: "vip", label: "Key account", color: "#7dbde8" },
  ],
};

/** PostgREST returns the rows in its own order, not in the order of the ids. */
const createGetMany = (contacts: Contact[]) =>
  (async (_resource, { ids }) => ({
    data: contacts.filter(({ id }) => ids.includes(id)),
  })) as DataProvider["getMany"];

describe("participant rows", () => {
  const lena = buildContact({
    id: 3,
    first_name: "Lena",
    last_name: "Ortiz",
    title: "Orthopedic surgery",
    company_id: 1,
    company_name: "Acme",
    status: "hot",
  });
  const tomas = buildContact({
    id: 4,
    first_name: "Tomas",
    last_name: "Berg",
    title: "",
    company_id: 1,
    company_name: "Acme",
    status: "vip",
  });
  const renderRows = (contacts: Contact[], contactIds: number[]) =>
    render(
      <StoryWrapper
        store={memoryStore({ [CONFIGURATION_STORE_KEY]: CONFIGURATION })}
        dataProvider={{ getMany: createGetMany(contacts) }}
        data={{
          companies: [buildCompany()],
          contacts,
          deals: [buildDeal({ contact_ids: contactIds })],
        }}
        initialEntries={["/deals/1/show"]}
      >
        {null}
      </StoryWrapper>,
    );

  it("links each participant's avatar, name and title to their record", async () => {
    const screen = await renderRows([lena, tomas], [3, 4]);
    const participants = participantsOf(screen);

    await expect
      .element(
        participants.getByRole("link", {
          name: "Lena Ortiz Orthopedic surgery",
          exact: true,
        }),
      )
      .toHaveAttribute("href", "/contacts/3/show");
    await expect
      .element(
        participants.getByRole("link", { name: "Tomas Berg", exact: true }),
      )
      .toHaveAttribute("href", "/contacts/4/show");
    await expect.element(participants.getByText("LO")).toBeVisible();
    await expect.element(participants.getByText("TB")).toBeVisible();
  });

  it("shows each participant's configured status, and nothing for an unknown one", async () => {
    const screen = await renderRows(
      [lena, tomas, { ...avery, status: "retired" }],
      [3, 4, 1],
    );
    const participants = participantsOf(screen);

    await expect.element(participants.getByText("Hot")).toBeVisible();
    await expect.element(participants.getByText("Key account")).toBeVisible();
    await expect.element(participants.getByText("Avery Doctor")).toBeVisible();
    await expect
      .element(participants.getByText("retired"))
      .not.toBeInTheDocument();
  });

  it("keeps the order in which the participants joined the deal", async () => {
    const screen = await renderRows([lena, tomas], [4, 3]);
    const links = participantsOf(screen).getByRole("link");

    await expect.element(links.nth(0)).toHaveAccessibleName("Tomas Berg");
    await expect
      .element(links.nth(1))
      .toHaveAccessibleName("Lena Ortiz Orthopedic surgery");
  });
});

describe("adding a participant", () => {
  it("offers the practice's roster only after Add is pressed", async () => {
    const screen = await renderDeal();
    const roster = screen.getByRole("combobox", {
      name: "Add someone from this practice",
    });
    await expect.element(addButton(screen)).toBeVisible();
    await expect.element(roster).not.toBeInTheDocument();

    await addButton(screen).click();
    await expect.element(roster).toBeVisible();

    await addButton(screen).click();
    await expect.element(roster).not.toBeInTheDocument();
  });

  it("closes the roster and focuses the heading once someone is added", async () => {
    const screen = await renderDeal();

    await addBlake(screen);

    await expect
      .element(screen.getByRole("button", { name: "Add participant" }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("heading", { name: "Participants" }))
      .toHaveFocus();
  });

  it.each([
    { name: "no other open deal", others: [], from: null },
    { name: "one other open deal", others: [{ id: 7 }], from: 7 },
    { name: "several open deals", others: [{ id: 7 }, { id: 8 }], from: null },
  ])("names the deal to merge with $name", async ({ others, from }) => {
    openDeals = others;
    const screen = await renderDeal();

    await addBlake(screen);

    await expect.element(screen.getByText("Participant added")).toBeVisible();
    expect(linkRequests).toEqual([
      expect.objectContaining({
        p_deal_id: 1,
        p_contact_id: 2,
        p_from_deal_id: from,
      }),
    ]);
  });

  it.each([
    ["crm_deal_move_required", /several open deals for this practice/],
    ["crm_deal_not_open", /closed or archived/],
    ["crm_deal_date_conflict", /different onboarding or first-use dates/],
    ["crm_deal_participant_not_found", /own deal has just changed/],
    ["unexpected_hint", "The participant could not be added. Try again."],
  ])("explains the refusal %s next to the control", async (hint, message) => {
    refusal = hint;
    const screen = await renderDeal();

    await addBlake(screen);

    await expect
      .element(screen.getByRole("alert").filter({ hasText: message }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Add participant" }))
      .toBeVisible();
  });

  it("says when everyone at the practice already takes part", async () => {
    roster = [avery];
    const screen = await renderDeal();

    await addButton(screen).click();

    await expect
      .element(
        screen.getByText("There is no one else to add from this practice."),
      )
      .toBeVisible();
  });

  it.each([
    { name: "won", overrides: { stage: "won" } },
    { name: "archived", overrides: { archived_at: "2026-01-01T00:00:00Z" } },
  ])("is not offered on a deal that is $name", async ({ overrides }) => {
    const screen = await renderDeal(overrides);

    await expect
      .element(participantsOf(screen).getByText("Avery Doctor"))
      .toBeVisible();
    await expect.element(addButton(screen)).not.toBeInTheDocument();
  });
});

describe("while an add is being saved", () => {
  const MOVE_REQUIRED = /several open deals for this practice/;

  const holdLink = () => {
    let release = () => {};
    heldLink = new Promise((resolve) => {
      release = resolve;
    });
    return release;
  };

  const waitForLinkRequest = () =>
    expect.poll(() => linkRequests).toHaveLength(1);

  /** A DOM click, because Playwright's click waits for a locked button to unlock. */
  const pressAdd = (screen: Screen) =>
    (addButton(screen).element() as HTMLElement).click();

  const renderSheet = async () => {
    const dataProvider = createDataProvider({
      db: createCrmDb({
        companies: [buildCompany()],
        contacts: [avery, blake],
        deals: [
          buildDeal({ contact_ids: [1] }),
          buildDeal({ id: 2, name: "Other deal", contact_ids: [1] }),
        ],
      }),
      latency: 0,
      silent: true,
    });
    window.location.hash = "/deals/1/show";
    const screen = await render(
      <StoryWrapper dataProvider={dataProvider} routing="hash">
        {null}
      </StoryWrapper>,
    );
    return { screen, dataProvider };
  };

  afterEach(() => {
    window.location.hash = "";
  });

  it("keeps the roster open and locked, then explains a late refusal", async () => {
    refusal = "crm_deal_move_required";
    const release = holdLink();
    const screen = await renderDeal();
    await addBlake(screen);
    await waitForLinkRequest();

    await expect.element(addButton(screen)).toBeDisabled();
    pressAdd(screen);
    pressAdd(screen);

    await expect
      .element(screen.getByRole("combobox"))
      .toHaveTextContent("Blake Doctor");
    await expect
      .element(screen.getByRole("button", { name: "Add participant" }))
      .toBeDisabled();

    release();

    await expect
      .element(screen.getByRole("alert").filter({ hasText: MOVE_REQUIRED }))
      .toBeVisible();
    await expect.element(addButton(screen)).toBeEnabled();
    expect(linkRequests).toHaveLength(1);
  });

  it("forgets a refusal once the roster is closed", async () => {
    refusal = "crm_deal_move_required";
    const screen = await renderDeal();
    await addBlake(screen);
    const alert = screen.getByRole("alert").filter({ hasText: MOVE_REQUIRED });
    await expect.element(alert).toBeVisible();

    await addButton(screen).click();
    await expect.element(alert).not.toBeInTheDocument();

    await addButton(screen).click();
    await expect.element(screen.getByRole("combobox")).toBeVisible();
    await expect.element(alert).not.toBeInTheDocument();
  });

  it("stays locked when the sheet is reopened, and reports the refusal", async () => {
    refusal = "crm_deal_move_required";
    const release = holdLink();
    const { screen } = await renderSheet();
    await addBlake(screen);
    await waitForLinkRequest();

    await screen.getByRole("button", { name: "Close deal" }).click();
    await expect.element(participantsOf(screen)).not.toBeInTheDocument();
    await screen.getByRole("button", { name: /Acme deal/ }).click();
    await expect.element(addButton(screen)).toBeDisabled();

    release();

    await expect.element(screen.getByText(MOVE_REQUIRED)).toBeVisible();
    await expect.element(addButton(screen)).toBeEnabled();
  });

  it("explains the refusal when the deal is closed in the meantime", async () => {
    refusal = "crm_deal_not_open";
    const release = holdLink();
    const { screen, dataProvider } = await renderSheet();
    onStageMove = async () => {
      await dataProvider.update("deals", {
        id: 1,
        data: { stage: "lost" },
        previousData: { id: 1 },
      });
    };
    await addBlake(screen);
    await waitForLinkRequest();

    await screen.getByRole("button", { name: "Mark lost" }).click();
    await screen.getByRole("textbox").fill("Chose another vendor");
    await screen
      .getByRole("dialog", { name: "Mark lost" })
      .getByRole("button", { name: "Mark lost" })
      .click();
    await expect.element(addButton(screen)).not.toBeInTheDocument();

    release();

    await expect
      .element(screen.getByRole("alert").filter({ hasText: /closed or/ }))
      .toBeVisible();
  });

  it("leaves another deal's roster closed and unlocked", async () => {
    refusal = "crm_deal_move_required";
    const release = holdLink();
    const { screen } = await renderSheet();
    await addBlake(screen);
    await waitForLinkRequest();

    window.location.hash = "/deals/2/show";
    await expect
      .element(screen.getByRole("dialog", { name: "Other deal" }))
      .toBeVisible();
    await expect.element(addButton(screen)).toBeEnabled();
    await expect
      .element(addButton(screen))
      .toHaveAttribute("aria-expanded", "false");

    release();

    await expect.element(screen.getByText(MOVE_REQUIRED)).toBeVisible();
  });
});
