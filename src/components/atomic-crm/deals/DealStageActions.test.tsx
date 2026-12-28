import { render } from "vitest-browser-react";
import { userEvent } from "vitest/browser";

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

let refusal: string | null = null;
let moveRequests: Record<string, unknown>[] = [];

const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const fakePostgrest = async (input: RequestInfo | URL, init?: RequestInit) => {
  const { pathname } = new URL(String(input));
  if (!pathname.endsWith("/rpc/move_deal_stage")) return reply(200, []);
  moveRequests = [...moveRequests, JSON.parse(String(init?.body))];
  return refusal
    ? reply(400, { code: "22023", message: "raw error", hint: refusal })
    : reply(200, [{ deal_id: 1, stage: "won", replayed: false }]);
};

const renderDeal = (overrides: Parameters<typeof buildDeal>[0] = {}) =>
  render(
    <StoryWrapper
      data={{
        companies: [buildCompany()],
        contacts: [buildContact()],
        deals: [buildDeal({ stage: "in-discussion", ...overrides })],
      }}
      initialEntries={["/deals/1/show"]}
    >
      {null}
    </StoryWrapper>,
  );

type Screen = Awaited<ReturnType<typeof renderDeal>>;

const openCloseForm = async (screen: Screen, action: string) => {
  await screen.getByRole("button", { name: action }).click();
  return screen.getByRole("dialog", { name: action });
};

const fillWin = async (screen: Screen, signedOn: string) => {
  const dialog = await openCloseForm(screen, "Mark won");
  await dialog
    .getByLabelText(/signature evidence/i)
    .fill("Countersigned agreement on file");
  await dialog.getByLabelText(/signed on/i).fill(signedOn);
  return dialog;
};

const submitWin = async (screen: Screen, signedOn: string) => {
  const dialog = await fillWin(screen, signedOn);
  await dialog.getByRole("button", { name: "Save" }).click();
  return dialog;
};

beforeEach(() => {
  refusal = null;
  moveRequests = [];
  vi.stubGlobal("fetch", fakePostgrest);
  return () => vi.unstubAllGlobals();
});

describe("deal stage actions", () => {
  it.each([
    {
      name: "an initial deal",
      overrides: { stage: "initial" },
      actions: ["Move to In discussion", "Mark lost"],
    },
    {
      name: "a deal in discussion",
      overrides: {},
      actions: ["Mark won", "Mark lost"],
    },
    { name: "a won deal", overrides: { stage: "won" }, actions: [] },
    { name: "a lost deal", overrides: { stage: "lost" }, actions: [] },
    {
      name: "an archived deal",
      overrides: { archived_at: "2026-01-01T00:00:00Z" },
      actions: [],
    },
  ])("offers $name only its next stages", async ({ overrides, actions }) => {
    const screen = await renderDeal(overrides);

    await expect
      .element(screen.getByRole("heading", { name: "Acme deal" }))
      .toBeVisible();
    expect(
      screen
        .getByRole("button", { name: /^(Move to|Mark) / })
        .elements()
        .map((button) => button.textContent),
    ).toEqual(actions);
  });

  it("moves an initial deal to In discussion", async () => {
    const screen = await renderDeal({ stage: "initial" });

    await screen.getByRole("button", { name: "Move to In discussion" }).click();

    await expect.element(screen.getByText("Stage updated")).toBeVisible();
    expect(moveRequests).toEqual([
      { p_deal_id: 1, p_expected_stage: "initial", p_stage: "in-discussion" },
    ]);
  });

  it("records a win with its signature date and evidence", async () => {
    const screen = await renderDeal();

    const dialog = await submitWin(screen, "2026-01-15");

    await expect.element(dialog).not.toBeInTheDocument();
    expect(moveRequests).toEqual([
      {
        p_deal_id: 1,
        p_expected_stage: "in-discussion",
        p_stage: "won",
        p_signed_on: "2026-01-15",
        p_signature_evidence: "Countersigned agreement on file",
      },
    ]);
  });

  it("records a loss with its reason", async () => {
    const screen = await renderDeal({ stage: "initial" });

    const dialog = await openCloseForm(screen, "Mark lost");
    await dialog.getByLabelText(/lost reason/i).fill("Chose another vendor");
    await dialog.getByRole("button", { name: "Save" }).click();

    await expect.element(dialog).not.toBeInTheDocument();
    expect(moveRequests).toEqual([
      {
        p_deal_id: 1,
        p_expected_stage: "initial",
        p_stage: "lost",
        p_lost_reason: "Chose another vendor",
      },
    ]);
  });

  it("refuses an unsigned win without sending it", async () => {
    const screen = await renderDeal();

    const dialog = await openCloseForm(screen, "Mark won");
    await dialog.getByLabelText(/signature evidence/i).fill("   ");
    await dialog.getByRole("button", { name: "Save" }).click();

    await expect.poll(() => dialog.getByText("Required").all().length).toBe(2);
    expect(moveRequests).toEqual([]);
  });

  it.each([
    { name: "Enter in the date", isEnter: true },
    { name: "Save", isEnter: false },
  ])(
    "refuses a win with $name after its signature date is cleared",
    async ({ isEnter }) => {
      const screen = await renderDeal();
      const dialog = await fillWin(screen, "2026-01-15");

      await userEvent.keyboard("{Delete}");
      await expect.element(dialog.getByLabelText(/signed on/i)).toHaveValue("");
      if (isEnter) await userEvent.keyboard("{Enter}");
      else await dialog.getByRole("button", { name: "Save" }).click();

      await expect.element(dialog.getByText("Required")).toBeVisible();
      expect(moveRequests).toEqual([]);
    },
  );

  it("submits with Enter the date completed after one part was cleared", async () => {
    const screen = await renderDeal();
    const dialog = await fillWin(screen, "2026-01-15");

    await userEvent.keyboard("{Delete}02{Enter}");

    await expect.element(dialog).not.toBeInTheDocument();
    expect(moveRequests).toMatchObject([
      { p_stage: "won", p_signed_on: "2026-02-15" },
    ]);
  });

  it("refuses a signature date in the future", async () => {
    const screen = await renderDeal();

    const dialog = await submitWin(screen, "2900-01-01");

    await expect
      .element(dialog.getByText("The signature date cannot be in the future"))
      .toBeVisible();
    expect(moveRequests).toEqual([]);
  });

  it.each([
    ["crm_deal_close_evidence", /was not accepted/],
    ["crm_deal_stage_conflict", /stage has just changed/],
    ["crm_deal_closed", /already closed/],
    ["unexpected_hint", "The stage could not be saved. Try again."],
  ])("explains the refusal %s and keeps the form", async (hint, message) => {
    refusal = hint;
    const screen = await renderDeal();

    const dialog = await submitWin(screen, "2026-01-15");

    await expect
      .element(dialog.getByRole("alert").filter({ hasText: message }))
      .toBeVisible();
    await expect
      .element(dialog.getByLabelText(/signature evidence/i))
      .toHaveValue("Countersigned agreement on file");
  });
});
