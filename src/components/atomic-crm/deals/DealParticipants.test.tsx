import { render } from "vitest-browser-react";

import {
  StoryWrapper,
  buildCompany,
  buildContact,
  buildDeal,
} from "@/test/StoryWrapper";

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

const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const fakePostgrest = async (input: RequestInfo | URL, init?: RequestInit) => {
  const { pathname } = new URL(String(input));
  if (pathname.endsWith("/rpc/link_deal_participant")) {
    linkRequests = [...linkRequests, JSON.parse(String(init?.body))];
    return refusal
      ? reply(400, { code: "22023", message: "raw error", hint: refusal })
      : reply(200, [{ deal_id: 1, replayed: false }]);
  }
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

const addBlake = async (screen: Awaited<ReturnType<typeof renderDeal>>) => {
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
  vi.stubGlobal("fetch", fakePostgrest);
  return () => vi.unstubAllGlobals();
});

describe("adding a participant", () => {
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
      .element(screen.getByRole("heading", { name: "Participants (1)" }))
      .toBeVisible();
  });

  it("says when everyone at the practice already takes part", async () => {
    roster = [avery];
    const screen = await renderDeal();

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
      .element(screen.getByRole("heading", { name: "Participants (1)" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Add participant" }))
      .not.toBeInTheDocument();
  });
});
