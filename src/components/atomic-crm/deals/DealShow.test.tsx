import { format } from "date-fns";
import type { Identifier } from "ra-core";
import { render } from "vitest-browser-react";
import { userEvent } from "vitest/browser";

import {
  buildCompany,
  buildDeal,
  createCrmDb,
  StoryWrapper,
} from "@/test/StoryWrapper";

import designRegions from "../../../../docs/design/crm-redesign/regions.json";
import { createDataProvider } from "../providers/fakerest";
import {
  BoardDeal,
  ClosingDate,
  LINKED_VENDOR_ID,
  Lost,
  RcmCompany,
  Terms,
  VendorKnown,
  WithDeletedContact,
  WithNotes,
  Won,
} from "./DealShow.stories";

// The stage buttons, part of the sheet's height, only show with the Supabase backend.
vi.hoisted(() => {
  window._atomicCrmConfig = {
    supabaseUrl: "http://localhost:54321",
    supabasePublishableKey: "test-key",
  };
});

const readDetails = () =>
  [...document.querySelectorAll('[data-region="details"] dl > div')].map(
    (row) => [
      row.querySelector("dt")!.textContent,
      row.querySelector("dd")!.textContent,
    ],
  );

const valueOf = (label: string) =>
  readDetails().find(([name]) => name === label)?.[1];

const readEstimate = () =>
  [...document.querySelectorAll('[data-region="estimated-fees"] dl > div')].map(
    (figure) => [
      figure.querySelector("dd")!.textContent,
      figure.querySelector("dt")!.textContent,
    ],
  );

const readNotes = () =>
  [...document.querySelectorAll('[data-region="notes"] ol > li')].map((item) =>
    item.textContent!.trim(),
  );

const fractionOf = (y: number) => y - Math.floor(y);

const readRegionOffset = (region: string) =>
  fractionOf(
    document.querySelector(`[data-region="${region}"]`)!.getBoundingClientRect()
      .top,
  );

// React Query retries a failed request three times before it reports the error.
const RETRIES_TIMEOUT_MS = 12_000;

const EARLIER_NOTE = "Jane Doe added a noteJan 10, 2025Earlier note";

describe("DealShow", () => {
  it("flags a past closing date", async () => {
    const screen = await render(
      <ClosingDate expectedClosingDate="2020-01-15" />,
    );

    await expect.element(screen.getByText("Acme deal")).toBeVisible();
    await expect.element(screen.getByText("Wed, Jan 15, 2020")).toBeVisible();
    await expect.element(screen.getByText("Past")).toBeVisible();
  });

  it("shows an out-of-range closing date as invalid instead of crashing", async () => {
    const screen = await render(
      <ClosingDate expectedClosingDate="20250-12-31" />,
    );

    await expect.element(screen.getByText("Invalid date")).toBeVisible();
    await expect.element(screen.getByText("Past")).not.toBeInTheDocument();
  });

  it("says when a deal has no closing date", async () => {
    const screen = await render(<ClosingDate expectedClosingDate={null} />);

    await expect.element(screen.getByText("No closing date")).toBeVisible();
    await expect.element(screen.getByText("Past")).not.toBeInTheDocument();
  });

  it("shows a win with its evidence, and onboarding apart from first use", async () => {
    const screen = await render(<Won />);
    const steps = screen
      .getByRole("group", { name: "Agreement progress" })
      .getByRole("listitem");

    await expect
      .poll(() => steps.elements().map(({ textContent }) => textContent))
      .toEqual([
        expect.stringMatching(/^InitialJan 1/),
        "In discussion",
        expect.stringMatching(/^WonJan 15/),
        expect.stringMatching(/^OnboardedFeb 10/),
        "First use",
      ]);
    await expect.element(steps.nth(3)).toHaveAttribute("aria-current", "step");
    await expect
      .element(screen.getByText("Countersigned agreement on file"))
      .toBeVisible();
  });

  it("replaces the actions with the reason on a lost deal", async () => {
    const screen = await render(<Lost />);

    await expect
      .element(
        screen
          .getByRole("group", { name: "Lost reason" })
          .getByText("Chose another vendor"),
      )
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: /^(Mark|Move|Record) / }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByText(/A closed deal cannot be reopened/))
      .not.toBeInTheDocument();
  });

  it("marks no step of a lost deal as current", async () => {
    const screen = await render(<Lost />);
    const progress = screen.getByRole("group", { name: "Agreement progress" });

    await expect
      .poll(() =>
        progress
          .getByRole("listitem")
          .elements()
          .map(({ textContent }) => textContent),
      )
      .toEqual([
        expect.stringMatching(/^InitialJan 1/),
        ...["In discussion", "Won", "Onboarded", "First use"],
      ]);
    expect(progress.element().querySelector("[aria-current]")).toBeNull();
  });

  it("lists only the participants that still exist", async () => {
    const screen = await render(<WithDeletedContact />);
    const links = screen
      .getByRole("region", { name: "Participants" })
      .getByRole("link");

    await expect.element(links).toHaveLength(2);
    await expect
      .element(links.filter({ hasText: "Avery Doctor" }))
      .toHaveAttribute("href", "/contacts/1/show");
    await expect
      .element(links.filter({ hasText: "Blake Doctor" }))
      .toHaveAttribute("href", "/contacts/2/show");
  });

  it("lists Fee, Term, Expected closing, Up against, Categories and Account manager in the board's order", async () => {
    await render(
      <Terms deal={{ categories: [], expected_closing_date: null }} />,
    );

    await expect.poll(readDetails).toEqual([
      ["Fee", "15% of the cases we win"],
      ["Term", "1 year, from signature"],
      ["Expected closing", "No closing date"],
      ["Up against", "Not known"],
      ["Categories", "None"],
      ["Account manager", "Jane Doe"],
    ]);
  });

  it("ends the details with the description", async () => {
    await render(<Terms deal={{ description: "Four surgeons." }} />);

    await expect
      .poll(() => readDetails().at(-1))
      .toEqual(["Description", "Four surgeons."]);
  });

  it.each([
    {
      deal: { term_months: 24 },
      label: "Term",
      text: "2 years, from signature",
    },
    {
      deal: { term_months: 6 },
      label: "Term",
      text: "6 months, from signature",
    },
    { deal: { term_months: null }, label: "Term", text: "Term not set" },
    { deal: { fee_percent: null }, label: "Fee", text: "Fee not set" },
    {
      deal: { fee_percent: 17.25 },
      label: "Fee",
      text: "17.25% of the cases we win",
    },
  ])("reads $deal as $text", async ({ deal, label, text }) => {
    await render(<Terms deal={deal} />);

    await expect.poll(() => valueOf(label)).toBe(text);
  });

  it.each([
    { company: {}, text: "Example Claims Law, NSA disputes" },
    { company: { vendor_handles: null }, text: "Example Claims Law" },
    {
      company: {
        vendor_arrangement: "in_house" as const,
        vendor_name: null,
        vendor_handles: null,
      },
      text: "In house",
    },
    {
      company: {
        vendor_arrangement: "in_house" as const,
        vendor_name: null,
        vendor_handles: "Appeals",
      },
      text: "In house, Appeals",
    },
    {
      company: { vendor_name: null, vendor_company_id: LINKED_VENDOR_ID },
      text: "Example RCM, NSA disputes",
    },
    {
      company: {
        vendor_name: null,
        vendor_company_id: LINKED_VENDOR_ID,
        vendor_handles: null,
      },
      text: "Example RCM",
    },
    {
      company: { vendor_company_id: LINKED_VENDOR_ID },
      text: "Example Claims Law, NSA disputes",
    },
    {
      company: { vendor_name: null },
      text: "Not known, NSA disputes",
    },
    {
      company: {
        vendor_arrangement: "not_known" as const,
        vendor_name: null,
        vendor_handles: "Billing",
      },
      text: "Not known, Billing",
    },
    {
      company: {
        vendor_arrangement: "outside_vendor" as const,
        vendor_name: null,
        vendor_handles: null,
      },
      text: "Not known",
    },
  ])(
    "shows $text as what the deal is up against",
    async ({ company, text }) => {
      await render(<VendorKnown company={company} />);

      await expect.poll(() => valueOf("Up against")).toBe(text);
    },
  );

  it("never says Not known while the linked vendor loads", async () => {
    const shown = new Set<string | null | undefined>();
    const observer = new MutationObserver(() =>
      shown.add(valueOf("Up against")),
    );
    observer.observe(document.body, { childList: true, subtree: true });
    onTestFinished(() => observer.disconnect());

    await render(
      <VendorKnown
        company={{ vendor_name: null, vendor_company_id: LINKED_VENDOR_ID }}
      />,
    );

    await expect
      .poll(() => valueOf("Up against"))
      .toBe("Example RCM, NSA disputes");
    expect([...shown].filter(Boolean)).toEqual(["Example RCM, NSA disputes"]);
  });

  it.each([
    { failing: "company", failingId: 1, text: "Example RCM, NSA disputes" },
    {
      failing: "linked vendor",
      failingId: LINKED_VENDOR_ID,
      text: "Example RCM, NSA disputes",
    },
  ])(
    "shows an error with Retry when the $failing cannot be loaded",
    async ({ failingId, text }) => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      let isOffline = true;
      const base = createDataProvider({
        db: createCrmDb({
          companies: [
            buildCompany({
              vendor_arrangement: "outside_vendor",
              vendor_company_id: LINKED_VENDOR_ID,
              vendor_handles: "NSA disputes",
            }),
            buildCompany({ id: LINKED_VENDOR_ID, name: "Example RCM" }),
          ],
          deals: [buildDeal()],
        }),
        latency: 0,
        silent: true,
      });
      const assertOnline = (resource: string, ids: Identifier[]) => {
        if (isOffline && resource === "companies" && ids.includes(failingId)) {
          throw new Error("Failed to fetch");
        }
      };
      const getOne: typeof base.getOne = async (resource, params) => {
        assertOnline(resource, [params.id]);
        return base.getOne(resource, params);
      };
      const getMany: typeof base.getMany = async (resource, params) => {
        assertOnline(resource, params.ids);
        return base.getMany(resource, params);
      };
      const screen = await render(
        <StoryWrapper
          dataProvider={{ ...base, getOne, getMany }}
          initialEntries={["/deals/1/show"]}
        >
          {null}
        </StoryWrapper>,
      );
      const alert = screen.getByRole("alert");
      await expect
        .element(alert, { timeout: RETRIES_TIMEOUT_MS })
        .toMatchTextContent("The current vendor could not be loaded.");

      isOffline = false;
      await alert.getByRole("button", { name: "Retry" }).click();

      await expect.poll(() => valueOf("Up against")).toBe(text);
      await expect.element(alert).not.toBeInTheDocument();
    },
    20_000,
  );

  it("leaves Up against out for an RCM company", async () => {
    const screen = await render(<RcmCompany />);

    await expect
      .element(screen.getByRole("link", { name: /Acme/ }))
      .toBeVisible();
    await expect.poll(() => valueOf("Account manager")).toBe("Jane Doe");
    expect(valueOf("Up against")).toBeUndefined();
  });

  it("shows the yearly forecast and the four numbers it comes from", async () => {
    const screen = await render(<BoardDeal />);

    await expect.element(screen.getByText("About $91K a year")).toBeVisible();
    await expect
      .element(screen.getByText("Our forecast, not a contract value."))
      .toBeVisible();
    expect(readEstimate()).toEqual([
      ["60", "cases a month"],
      ["70%", "expected win rate"],
      ["$1,200", "average award"],
      ["15%", "our fee"],
    ]);
  });

  it("keeps the decimals of the numbers behind the estimate", async () => {
    await render(
      <Terms
        deal={{
          cases_per_month: 1250,
          win_rate_percent: 62.5,
          average_award: 1200.5,
          fee_percent: 12.25,
        }}
      />,
    );

    await expect
      .poll(() => readEstimate().map(([value]) => value))
      .toEqual(["1,250", "62.5%", "$1,200.50", "12.25%"]);
  });

  it("shows an older amount as the estimate without the numbers", async () => {
    const screen = await render(<Terms deal={{ amount: 48000 }} />);

    await expect.element(screen.getByText("About $48K a year")).toBeVisible();
    expect(readEstimate()).toEqual([]);
  });

  it("asks for the numbers when there is nothing to estimate", async () => {
    const screen = await render(<Terms deal={{ amount: null }} />);

    await expect
      .element(
        screen.getByText(
          "Add cases a month, win rate and average award to see a yearly estimate.",
        ),
      )
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Add estimate" }))
      .toBeVisible();
    await expect
      .element(screen.getByText(/^About .* a year$/))
      .not.toBeInTheDocument();
  });

  it.each([
    { amount: null, shown: /to see a yearly estimate/ },
    { amount: 48000, shown: "About $48K a year" },
  ])(
    "offers no estimate change on an archived deal with an amount of $amount",
    async ({ amount, shown }) => {
      const screen = await render(
        <Terms deal={{ amount, archived_at: "2026-01-10T09:00:00.000Z" }} />,
      );

      await expect.element(screen.getByText(shown)).toBeVisible();
      await expect
        .element(screen.getByRole("button", { name: /(Add|Edit) estimate/ }))
        .not.toBeInTheDocument();
    },
  );

  it("starts each section at the design's fraction of a pixel, which sets its captured height", async () => {
    const screen = await render(<BoardDeal />);
    const participants = screen
      .getByRole("region", { name: "Participants" })
      .getByRole("link");
    await expect.element(participants).toHaveLength(2);
    await expect.poll(() => valueOf("Up against")).toContain("NSA disputes");
    await expect.poll(readNotes).toHaveLength(1);

    const { regions } = designRegions.deal;
    for (const region of [
      "estimated-fees",
      "details",
      "participants",
      "notes",
    ] as const) {
      const [, designTop] = regions[region];
      expect(readRegionOffset(region), region).toBeCloseTo(
        fractionOf(designTop),
        1,
      );
    }
  });

  it("adds a note at the top with the operator's name and today's time", async () => {
    const screen = await render(<WithNotes />);
    await expect.poll(readNotes).toEqual([EARLIER_NOTE]);

    await screen.getByRole("button", { name: "Add note" }).click();
    const composer = screen.getByPlaceholder("Add a note");
    await expect.element(composer).toHaveFocus();
    const before = format(new Date(), "h:mm a");
    await composer.fill("Synthetic note");
    await screen.getByRole("button", { name: "Add this note" }).click();

    await expect.poll(readNotes).toHaveLength(2);
    const [added, earlier] = readNotes();
    const after = format(new Date(), "h:mm a");
    expect(
      [before, after].map(
        (time) => `Jane Doe added a note${time}Synthetic note`,
      ),
    ).toContain(added);
    expect(earlier).toBe(EARLIER_NOTE);
    await expect.element(composer).not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Add note" }))
      .toHaveFocus();
  });

  it("closes the note form without saving on Cancel", async () => {
    const screen = await render(<WithNotes notes={[]} />);
    await expect.element(screen.getByText("No notes yet")).toBeVisible();

    await screen.getByRole("button", { name: "Add note" }).click();
    await screen.getByRole("button", { name: "Cancel" }).click();

    await expect
      .element(screen.getByPlaceholder("Add a note"))
      .not.toBeInTheDocument();
    await expect.element(screen.getByText("No notes yet")).toBeVisible();
  });

  it("edits a note from its menu", async () => {
    const screen = await render(<WithNotes />);
    await screen.getByRole("button", { name: "More note actions" }).click();
    await screen.getByRole("menuitem", { name: "Edit note" }).click();

    await screen.getByPlaceholder("Add a note").fill("Corrected note");
    await screen.getByRole("button", { name: "Update note" }).click();

    await expect
      .poll(readNotes)
      .toEqual(["Jane Doe added a noteJan 10, 2025Corrected note"]);
    await expect
      .element(screen.getByPlaceholder("Add a note"))
      .not.toBeInTheDocument();
  });

  it("deletes a note from its menu by keyboard and keeps the focus in the sheet", async () => {
    const screen = await render(<WithNotes />);
    const menu = screen.getByRole("button", { name: "More note actions" });
    await expect.element(menu).toBeInTheDocument();
    (menu.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await expect
      .element(screen.getByRole("menuitem", { name: "Delete note" }))
      .toBeVisible();

    await screen.getByRole("menuitem", { name: "Delete note" }).click();

    await expect.element(screen.getByText("No notes yet")).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Add note" }))
      .toHaveFocus();
  });

  it("keeps links and attachments of a note usable", async () => {
    const screen = await render(
      <WithNotes
        notes={[
          {
            text: "See https://example.com/terms",
            attachments: [
              {
                src: "https://example.com/agreement.pdf",
                title: "agreement.pdf",
                type: "application/pdf",
              } as never,
            ],
          },
        ]}
      />,
    );

    await expect
      .element(screen.getByRole("link", { name: "https://example.com/terms" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("link", { name: "agreement.pdf" }))
      .toBeVisible();
  });
});
