import { format } from "date-fns";
import { HttpError } from "ra-core";
import { render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";

import {
  StoryWrapper,
  buildCompany,
  buildContact,
  buildDeal,
  createCrmDb,
} from "@/test/StoryWrapper";

import { createDataProvider } from "../providers/fakerest";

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

const progressOf = (screen: Screen) =>
  screen.getByRole("group", { name: "Agreement progress" });

const openCloseForm = async (screen: Screen, action: string) => {
  await screen.getByRole("button", { name: action }).click();
  return screen.getByRole("dialog", { name: action });
};

const fillWin = async (screen: Screen, signedOn: string) => {
  const dialog = await openCloseForm(screen, "Mark won");
  await dialog
    .getByLabelText(/signature evidence/i)
    .fill("Countersigned agreement on file");
  await dialog.getByLabelText("Signature date").fill(signedOn);
  return dialog;
};

const submitWin = async (screen: Screen, signedOn: string) => {
  const dialog = await fillWin(screen, signedOn);
  await dialog.getByRole("button", { name: "Mark won" }).click();
  return dialog;
};

beforeEach(() => {
  refusal = null;
  moveRequests = [];
  vi.stubGlobal("fetch", fakePostgrest);
  return () => vi.unstubAllGlobals();
});

describe("deal stage actions", () => {
  it.each(["Mark won", "Mark lost"])(
    "keeps the drawn width of %s on a small tablet",
    async (action) => {
      await page.viewport(600, 800);

      const dialog = await openCloseForm(await renderDeal(), action);

      await expect
        .poll(() => dialog.element().getBoundingClientRect().width)
        .toBe(432);
      await page.viewport(1280, 800);
    },
  );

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
    {
      name: "a won deal",
      overrides: { stage: "won" },
      actions: ["Mark onboarded"],
    },
    {
      name: "an onboarded deal",
      overrides: { stage: "won", onboarded_on: "2026-02-10" },
      actions: ["Record first use"],
    },
    {
      name: "a deal in use",
      overrides: {
        stage: "won",
        onboarded_on: "2026-02-10",
        first_used_on: "2026-03-05",
      },
      actions: [],
    },
    {
      name: "an archived won deal",
      overrides: { stage: "won", archived_at: "2026-01-01T00:00:00Z" },
      actions: [],
    },
    { name: "a lost deal", overrides: { stage: "lost" }, actions: [] },
    {
      name: "an archived deal",
      overrides: { archived_at: "2026-01-01T00:00:00Z" },
      actions: [],
    },
  ])("offers $name only its next steps", async ({ overrides, actions }) => {
    const screen = await renderDeal(overrides);

    await expect
      .element(screen.getByRole("heading", { name: "Acme deal" }))
      .toBeVisible();
    expect(
      screen
        .getByRole("button", { name: /^(Move to|Mark|Record) / })
        .elements()
        .map((button) => button.textContent),
    ).toEqual(actions);
  });

  it("moves an initial deal to In discussion", async () => {
    const screen = await renderDeal({ stage: "initial" });

    await screen.getByRole("button", { name: "Move to In discussion" }).click();

    await expect.element(screen.getByText("Stage updated")).toBeVisible();
    await expect.element(progressOf(screen)).toHaveFocus();
    expect(moveRequests).toEqual([
      { p_deal_id: 1, p_expected_stage: "initial", p_stage: "in-discussion" },
    ]);
  });

  it("records a win with its signature date and evidence", async () => {
    const screen = await renderDeal();

    const dialog = await submitWin(screen, "Jan 15, 2026");

    await expect.element(dialog).not.toBeInTheDocument();
    await expect.element(progressOf(screen)).toHaveFocus();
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
    await dialog.getByRole("button", { name: "Mark lost" }).click();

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

  it("starts the signature date at today and saves it as typed text", async () => {
    const today = new Date();
    const screen = await renderDeal();

    const dialog = await openCloseForm(screen, "Mark won");
    await expect
      .element(dialog.getByLabelText("Signature date"))
      .toHaveValue(format(today, "MMM d, yyyy"));
    await dialog.getByLabelText(/signature evidence/i).fill("On file");
    await dialog.getByRole("button", { name: "Mark won" }).click();

    await expect.element(dialog).not.toBeInTheDocument();
    expect(moveRequests).toMatchObject([
      { p_signed_on: format(today, "yyyy-MM-dd") },
    ]);
  });

  describe("around midnight", () => {
    const setClock = (day: number, hours: number, minutes: number) =>
      vi.setSystemTime(new Date(2026, 11, day, hours, minutes));

    beforeEach(() => {
      setClock(30, 23, 55);
      return () => vi.useRealTimers();
    });

    it("dates a win on the day its form opens, not the day its sheet did", async () => {
      const screen = await renderDeal();
      await expect
        .element(screen.getByRole("button", { name: "Mark won" }))
        .toBeVisible();

      setClock(31, 0, 5);
      const dialog = await openCloseForm(screen, "Mark won");
      await expect
        .element(dialog.getByLabelText("Signature date"))
        .toHaveValue("Dec 31, 2026");
      await dialog.getByLabelText(/signature evidence/i).fill("On file");
      await dialog.getByRole("button", { name: "Mark won" }).click();

      await expect.element(dialog).not.toBeInTheDocument();
      expect(moveRequests).toMatchObject([{ p_signed_on: "2026-12-31" }]);
    });

    it("starts at the new day when the form is opened again", async () => {
      const screen = await renderDeal();
      const firstDialog = await fillWin(screen, "Dec 29, 2026");
      await firstDialog.getByRole("button", { name: "Cancel" }).click();
      await expect.element(firstDialog).not.toBeInTheDocument();

      setClock(31, 0, 5);
      const dialog = await openCloseForm(screen, "Mark won");

      await expect
        .element(dialog.getByLabelText("Signature date"))
        .toHaveValue("Dec 31, 2026");
    });

    it("keeps what was typed when midnight passes in an open form", async () => {
      refusal = "unexpected_hint";
      const dialog = await fillWin(await renderDeal(), "Dec 29, 2026");

      setClock(31, 0, 5);
      await dialog.getByRole("button", { name: "Mark won" }).click();

      await expect.element(dialog.getByRole("alert")).toBeVisible();
      await expect
        .element(dialog.getByLabelText("Signature date"))
        .toHaveValue("Dec 29, 2026");
      await expect
        .element(dialog.getByLabelText(/signature evidence/i))
        .toHaveValue("Countersigned agreement on file");
      expect(moveRequests).toMatchObject([{ p_signed_on: "2026-12-29" }]);
    });
  });

  it.each(["", "   "])(
    "refuses a win with the evidence %j and keeps the form",
    async (evidence) => {
      const screen = await renderDeal();

      const dialog = await openCloseForm(screen, "Mark won");
      await dialog.getByLabelText(/signature evidence/i).fill(evidence);
      await dialog.getByRole("button", { name: "Mark won" }).click();

      await expect
        .element(dialog.getByLabelText(/signature evidence/i))
        .toHaveAccessibleDescription("Required");
      await expect.element(dialog.getByLabelText("Signature date")).toBeValid();
      expect(moveRequests).toEqual([]);
    },
  );

  it("refuses a loss without a reason", async () => {
    const screen = await renderDeal();

    const dialog = await openCloseForm(screen, "Mark lost");
    await dialog.getByRole("button", { name: "Mark lost" }).click();

    await expect.element(dialog.getByText("Required")).toBeVisible();
    expect(moveRequests).toEqual([]);
  });

  it("closes the form without sending it on Cancel", async () => {
    const screen = await renderDeal();

    const dialog = await fillWin(screen, "Jan 15, 2026");
    await dialog.getByRole("button", { name: "Cancel" }).click();

    await expect.element(dialog).not.toBeInTheDocument();
    expect(moveRequests).toEqual([]);
  });

  it.each([
    { name: "Enter in the date", isEnter: true },
    { name: "Mark won", isEnter: false },
  ])(
    "refuses a win with $name after its signature date is cleared",
    async ({ isEnter }) => {
      const screen = await renderDeal();
      const dialog = await fillWin(screen, "");

      if (isEnter) await userEvent.keyboard("{Enter}");
      else await dialog.getByRole("button", { name: "Mark won" }).click();

      await expect
        .element(dialog.getByLabelText("Signature date"))
        .toHaveAccessibleDescription("Required");
      expect(moveRequests).toEqual([]);
    },
  );

  it.each(["soon", "Feb 30, 2026", "Jan 15, 26", "J 15, 2026"])(
    "refuses the signature date %s, which is not a date",
    async (signedOn) => {
      const screen = await renderDeal();

      const dialog = await submitWin(screen, signedOn);

      await expect
        .element(dialog.getByLabelText("Signature date"))
        .toHaveAccessibleDescription("Enter a date like Dec 30, 2026");
      expect(moveRequests).toEqual([]);
    },
  );

  it("refuses a signature date in the future", async () => {
    const screen = await renderDeal();

    const dialog = await submitWin(screen, "Jan 1, 2900");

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

    const dialog = await submitWin(screen, "Jan 15, 2026");

    await expect
      .element(dialog.getByRole("alert").filter({ hasText: message }))
      .toBeVisible();
    await expect
      .element(dialog.getByLabelText(/signature evidence/i))
      .toHaveValue("Countersigned agreement on file");
    await expect
      .element(dialog.getByLabelText("Signature date"))
      .toHaveValue("Jan 15, 2026");
  });
});

const DATE_LABEL = /(onboarded|first used) on/i;

describe("adoption dates", () => {
  const renderWonDeal = async (
    overrides: Parameters<typeof buildDeal>[0] = {},
  ) => {
    const dataProvider = createDataProvider({
      db: createCrmDb({
        companies: [buildCompany()],
        deals: [
          buildDeal({ stage: "won", signed_on: "2026-01-15", ...overrides }),
        ],
      }),
      latency: 0,
      silent: true,
    });
    const update = vi.spyOn(dataProvider, "update");
    const screen = await render(
      <StoryWrapper
        dataProvider={dataProvider}
        initialEntries={["/deals/1/show"]}
      >
        {null}
      </StoryWrapper>,
    );
    const readDates = async () => {
      const { data } = await dataProvider.getOne("deals", { id: 1 });
      return [data.stage, data.onboarded_on, data.first_used_on];
    };
    return { screen, update, readDates };
  };

  const saveDate = async (screen: Screen, action: string, date?: string) => {
    const dialog = await openCloseForm(screen, action);
    if (date) await dialog.getByLabelText(DATE_LABEL).fill(date);
    await dialog.getByRole("button", { name: "Save" }).click();
    return dialog;
  };

  it("records onboarding without first use, then offers first use", async () => {
    const { screen, readDates } = await renderWonDeal();
    const readSteps = () =>
      progressOf(screen)
        .getByRole("listitem")
        .elements()
        .map(({ textContent }) => textContent)
        .slice(-2);

    const dialog = await saveDate(screen, "Mark onboarded", "2026-02-10");

    await expect.element(dialog).not.toBeInTheDocument();
    await expect
      .poll(readSteps)
      .toEqual([expect.stringMatching(/^OnboardedFeb 10/), "First use"]);
    await expect.element(progressOf(screen)).toHaveFocus();
    expect(await readDates()).toEqual(["won", "2026-02-10", undefined]);

    await saveDate(screen, "Record first use", "2026-03-05");

    await expect
      .poll(readSteps)
      .toEqual([
        expect.stringMatching(/^OnboardedFeb 10/),
        expect.stringMatching(/^First useMar 5/),
      ]);
    await expect.element(progressOf(screen)).toHaveFocus();
    expect(await readDates()).toEqual(["won", "2026-02-10", "2026-03-05"]);
  });

  it("refuses a date with a five-digit year and keeps the sheet", async () => {
    const { screen, update, readDates } = await renderWonDeal();

    const dialog = await saveDate(screen, "Mark onboarded", "12026-01-01");

    await expect
      .element(dialog.getByLabelText(DATE_LABEL))
      .toHaveAccessibleDescription(/the date was not accepted/);
    expect(update).not.toHaveBeenCalled();
    expect(await readDates()).toEqual(["won", undefined, undefined]);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect.element(progressOf(screen)).toBeVisible();
  });

  it("starts from today", async () => {
    const { screen, readDates } = await renderWonDeal();

    const dialog = await saveDate(screen, "Mark onboarded");

    await expect.element(dialog).not.toBeInTheDocument();
    expect(await readDates()).toEqual([
      "won",
      format(new Date(), "yyyy-MM-dd"),
      undefined,
    ]);
  });

  it("refuses an onboarding date in the future", async () => {
    const { screen, readDates } = await renderWonDeal();

    const dialog = await saveDate(screen, "Mark onboarded", "2900-01-01");

    await expect
      .element(dialog.getByText("The date cannot be in the future"))
      .toBeVisible();
    expect(await readDates()).toEqual(["won", undefined, undefined]);
  });

  it.each([
    ["crm_deal_date_invalid", /date was not accepted/],
    ["unexpected_hint", "The date could not be saved. Try again."],
  ])("explains the refusal %s and keeps the form", async (hint, message) => {
    const { screen, update } = await renderWonDeal();
    update.mockRejectedValueOnce(new HttpError("raw error", 400, { hint }));

    const dialog = await saveDate(screen, "Mark onboarded", "1800-01-01");

    await expect
      .element(dialog.getByRole("alert").filter({ hasText: message }))
      .toBeVisible();
    await expect
      .element(dialog.getByLabelText(DATE_LABEL))
      .toHaveValue("1800-01-01");
  });
});
