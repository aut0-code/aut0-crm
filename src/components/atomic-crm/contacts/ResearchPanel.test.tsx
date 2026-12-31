import { render } from "vitest-browser-react";
import { page as browserPage, userEvent } from "vitest/browser";

import { createDataProvider } from "@/components/atomic-crm/providers/fakerest";
import {
  buildCompany,
  buildContact,
  createCrmDb,
  StoryWrapper,
} from "@/test/StoryWrapper";
import { ContactShow } from "./ContactShow";

type Row = Record<string, unknown>;

const { mockIsMobile, readView } = vi.hoisted(() => {
  window._atomicCrmConfig = {
    supabaseUrl: "http://crm.invalid",
    supabasePublishableKey: "test-key",
  };
  return {
    mockIsMobile: vi.fn(),
    readView: vi.fn<(view: string) => Response>(),
  };
});
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: mockIsMobile }));
vi.mock("../providers/supabase/supabase", async () => {
  const { createClient } = await import("@supabase/supabase-js");
  const client = createClient("http://crm.invalid", "test-key", {
    auth: { persistSession: false },
    global: {
      fetch: async (input) =>
        readView(new URL(String(input)).pathname.split("/").pop()!),
    },
  });
  return { getSupabaseClient: () => client };
});

const HARBOR = 10;
const FIRM = 20;
const NPI = "1234567893";
const LOAD_ERROR = "Provider research could not be loaded.";
const AFTER_AUTOMATIC_RETRIES = { timeout: 12000 };

const VIEWPORTS = [
  { surface: "desktop record", width: 1280, height: 800 },
  { surface: "mobile details", width: 390, height: 844 },
];

const researchRow = {
  source: "provider_export",
  source_id: "SYN-SECRET-ID",
  snapshot_key: "SYN-SECRET-KEY",
  captured_at: "2024-12-01T12:00:00+00:00",
  scores: { research: 87, working_priority: 0 },
  sales_profile: "Synthetic sales profile",
  in_working_cohort: true,
  relationship_flags: { known: true, prior_client: false, referred: null },
  edited_fields: [] as string[],
};

const unavailableResearch = {
  ...researchRow,
  scores: {},
  sales_profile: null,
  relationship_flags: { known: null },
};

const restriction = { contact_id: 1, reason_code: "requested" };

const serveViews = (views: Record<string, Row[]> = {}) =>
  readView.mockImplementation((view) => Response.json(views[view] ?? []));

const failView = (failing: string, views: Record<string, Row[]> = {}) =>
  readView.mockImplementation((view) =>
    view === failing
      ? Response.json({ message: "synthetic failure" }, { status: 500 })
      : Response.json(views[view] ?? []),
  );

const renderContact = async ({ width, height }: (typeof VIEWPORTS)[number]) => {
  await browserPage.viewport(width, height);
  mockIsMobile.mockReturnValue(width < 768);
  const screen = await render(
    <StoryWrapper
      dataProvider={createDataProvider({
        db: createCrmDb({
          contacts: [
            buildContact({
              id: 1,
              first_name: "Avery",
              last_name: "Test",
              company_id: HARBOR,
            }),
          ],
          companies: [buildCompany({ id: HARBOR, name: "Harbor" })],
        }),
        silent: true,
      })}
      initialEntries={["/?tab=details"]}
    >
      <ContactShow resource="contacts" id={1} />
    </StoryWrapper>,
  );
  const card = screen.getByRole("region", { name: "Provider research" });
  const readRow = (label: string) =>
    [...card.element().querySelectorAll("dt")].find(
      ({ textContent }) => textContent === label,
    )?.nextElementSibling;
  const expectRow = (label: string) =>
    expect.poll(() => readRow(label)?.textContent);
  return { card, readRow, expectRow };
};

describe.each(VIEWPORTS)("ResearchPanel in the $surface", (viewport) => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    return () => vi.restoreAllMocks();
  });

  it("shows the researched profile with its provenance", async () => {
    serveViews({
      contact_research: [researchRow],
      contact_identifiers: [{ value: NPI }],
    });

    const { card, expectRow } = await renderContact(viewport);

    await expectRow("NPI").toBe(NPI);
    await expectRow("Priority").toBe("Yes");
    await expectRow("Sales profile").toBe("Synthetic sales profile");
    await expectRow("Score: Research").toBe("87");
    await expectRow("Score: Working priority").toBe("0");
    await expectRow("Suppression").toBe("Not suppressed");
    await expect.element(card).toMatchTextContent("Provider export");
    await expect.element(card).toMatchTextContent("Captured Dec 1, 2024");
    await expect.element(card).not.toMatchTextContent("SYN-SECRET");
    await expect.element(card).not.toMatchTextContent("Edited in the CRM");
  });

  it("says which values were edited in the CRM", async () => {
    serveViews({
      contact_research: [
        {
          ...researchRow,
          edited_fields: ["sales_profile", "relationship_flags"],
        },
      ],
    });

    const { card } = await renderContact(viewport);

    await expect
      .element(card)
      .toMatchTextContent("Edited in the CRM: sales profile, relationships");
  });

  it("leaves NPI and sales profile blank and says research is not available", async () => {
    serveViews({ contact_research: [unavailableResearch] });

    const { card, expectRow } = await renderContact(viewport);

    await expect.element(card).toMatchTextContent("Research not available");
    await expectRow("Priority").toBe("Yes");
    await expectRow("Known relationship").toBe("Unknown");
    await expectRow("NPI").toBe("");
    await expectRow("Sales profile").toBe("");
  });

  it("tells unknown from false", async () => {
    serveViews({ contact_research: [researchRow] });

    const { readRow, expectRow } = await renderContact(viewport);

    await expectRow("Known relationship").toBe("Yes");
    await expectRow("Prior client").toBe("No");
    await expectRow("Referred").toBe("Unknown");
    const getLook = (label: string) => {
      const chip = readRow(label)!.firstElementChild!;
      return {
        border: getComputedStyle(chip).borderStyle,
        icon: chip.querySelector("svg")!.innerHTML,
      };
    };
    const no = getLook("Prior client");
    const unknown = getLook("Referred");
    expect([no.border, unknown.border]).toEqual(["solid", "dashed"]);
    expect(unknown.icon).not.toBe(no.icon);
  });

  it("shows a suppressed provider with the known firm", async () => {
    serveViews({
      contact_restrictions: [restriction],
      contact_company_memberships: [
        { role: "doctor", companies: { id: HARBOR, name: "Harbor" } },
      ],
      rcm_practice_links: [{ rcm_company_id: FIRM }],
      companies: [{ id: FIRM, name: "Ledger RCM" }],
    });

    const { card, expectRow } = await renderContact(viewport);

    await expectRow("Suppression").toBe("Suppressed");
    await expectRow("Practices and firms").toBe(
      "HarborDoctorLedger RCMBilling firm",
    );
    await expect
      .element(card.getByRole("link", { name: "Ledger RCM" }))
      .toHaveAttribute("href", `/companies/${FIRM}/show`);
  });

  it("retries a failed read and moves focus to the card", async () => {
    failView("contact_research");
    const { card, expectRow } = await renderContact(viewport);
    const retry = card.getByRole("button", { name: "Retry" });
    await expect.element(retry, AFTER_AUTOMATIC_RETRIES).toBeVisible();
    await expect
      .element(card.getByRole("alert"))
      .toMatchTextContent(LOAD_ERROR);

    serveViews({ contact_research: [researchRow] });
    (retry.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");

    await expectRow("Score: Research").toBe("87");
    await expect.element(card.getByRole("alert")).not.toBeInTheDocument();
    await expect.element(card).toHaveFocus();
  });

  it("keeps the suppression status when research fails", async () => {
    failView("contact_research", { contact_restrictions: [restriction] });

    const { card, expectRow } = await renderContact(viewport);

    await expect
      .element(card.getByRole("alert"), AFTER_AUTOMATIC_RETRIES)
      .toMatchTextContent(LOAD_ERROR);
    await expectRow("Suppression").toBe("Suppressed");
  });

  it("never says not suppressed when the suppression check fails", async () => {
    failView("contact_restrictions", { contact_research: [researchRow] });

    const { card, expectRow } = await renderContact(viewport);

    await expectRow("Suppression").toBe("Checking");
    await expect
      .element(card.getByText("Could not be checked"), AFTER_AUTOMATIC_RETRIES)
      .toBeVisible();
    await expectRow("Score: Research").toBe("87");
  });
});
