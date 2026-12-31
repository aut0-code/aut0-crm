import { useState } from "react";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import {
  buildCompany,
  buildContact,
  buildDeal,
  buildDealWithRequiredFieldsOnly,
  StoryWrapper,
} from "@/test/StoryWrapper";
import { i18nProvider } from "../providers/commons/i18nProvider";
import { config } from "../root/config";
import type { Company, Deal } from "../types";
import { CompanyShow } from "./CompanyShow";

const mockIsMobile = vi.hoisted(() => vi.fn(() => true));
vi.mock("@/hooks/use-mobile", () => ({
  useIsMobile: mockIsMobile,
}));

describe("CompanyShow on mobile", () => {
  beforeEach(() => {
    mockIsMobile.mockReturnValue(true);
  });

  it("lists the company contacts, each linking to its contact page", async () => {
    const screen = await render(
      <StoryWrapper
        data={{
          companies: [buildCompany({ id: 1, nb_contacts: 2 })],
          contacts: [
            buildContact({ id: 1, company_id: 1, title: "CTO" }),
            buildContact({
              id: 2,
              company_id: 1,
              first_name: "Grace",
              last_name: "Hopper",
              title: "Admiral",
            }),
            buildContact({
              id: 3,
              company_id: null,
              first_name: "Alan",
              last_name: "Turing",
            }),
          ],
        }}
      >
        <CompanyShow resource="companies" id={1} />
      </StoryWrapper>,
    );

    await expect
      .element(screen.getByRole("heading", { name: "Contacts" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("link", { name: /Ada Lovelace/ }))
      .toHaveAttribute("href", "/contacts/1/show");
    await expect
      .element(screen.getByRole("link", { name: /Grace Hopper/ }))
      .toHaveAttribute("href", "/contacts/2/show");
    await expect
      .element(screen.getByRole("link", { name: /Alan Turing/ }))
      .not.toBeInTheDocument();
  });

  it("hides the contacts block when the company has no contact", async () => {
    const screen = await render(
      <StoryWrapper
        data={{ companies: [buildCompany({ id: 1, nb_contacts: 0 })] }}
      >
        <CompanyShow resource="companies" id={1} />
      </StoryWrapper>,
    );

    await expect.element(screen.getByText("Acme")).toBeVisible();
    await expect
      .element(screen.getByRole("heading", { name: "Contacts" }))
      .not.toBeInTheDocument();
  });

  it("hides the contacts of the previous company while the next ones load", async () => {
    const CompanySwitcher = () => {
      const [id, setId] = useState(2);
      return (
        <>
          <CompanyShow resource="companies" id={id} />
          <button onClick={() => setId(1)}>Open Acme</button>
          <button onClick={() => setId(2)}>Open Globex</button>
        </>
      );
    };
    const screen = await render(
      <StoryWrapper
        data={{
          companies: [
            buildCompany({ id: 1, nb_contacts: 1 }),
            buildCompany({ id: 2, name: "Globex", nb_contacts: 1 }),
          ],
        }}
        dataProvider={{
          getManyReference: (_resource, { id }) =>
            id === 1
              ? Promise.resolve({
                  data: [buildContact({ company_id: 1 })] as any[],
                  total: 1,
                })
              : new Promise(() => {}),
        }}
      >
        <CompanySwitcher />
      </StoryWrapper>,
    );
    const acmeContact = screen.getByRole("link", { name: /Ada Lovelace/ });
    const globex = screen.getByRole("heading", { name: "Globex" });
    await expect.element(globex).toBeVisible();
    await screen.getByRole("button", { name: "Open Acme" }).click();
    await expect.element(acmeContact).toBeVisible();

    await screen.getByRole("button", { name: "Open Globex" }).click();

    await expect.element(globex).toBeVisible();
    await expect.element(acmeContact).not.toBeInTheDocument();
  });
});

describe("CompanyShow on desktop", () => {
  beforeEach(() => {
    mockIsMobile.mockReturnValue(false);
  });

  it("titles the page with the company name in its only level 1 heading", async () => {
    const screen = await render(
      <StoryWrapper
        data={{ companies: [buildCompany({ id: 1, name: "Summit Ortho" })] }}
      >
        <CompanyShow resource="companies" id={1} />
      </StoryWrapper>,
    );
    await expect
      .element(screen.getByRole("tab", { name: "Activity" }))
      .toBeVisible();

    const headings = screen.getByRole("heading", { level: 1 });

    expect(headings.elements()).toHaveLength(1);
    await expect.element(headings).toHaveTextContent("Summit Ortho");
  });

  it("lists a deal that only has the fields the database requires", async () => {
    const screen = await render(
      <StoryWrapper
        data={{
          companies: [buildCompany({ id: 1, nb_deals: 1 })],
          deals: [buildDealWithRequiredFieldsOnly({ company_id: 1 })],
        }}
        initialEntries={["/companies/1/show/deals"]}
      >
        {null}
      </StoryWrapper>,
    );

    await expect.element(screen.getByText("Acme deal")).toBeVisible();
  });

  it("shows the country of a company that has no other address field", async () => {
    const screen = await render(
      <StoryWrapper
        data={{
          companies: [
            buildCompany({
              id: 1,
              address: "",
              city: "",
              zipcode: "",
              state_abbr: "",
              country: "Spain",
            }),
          ],
        }}
        initialEntries={["/companies/1/show"]}
      >
        {null}
      </StoryWrapper>,
    );

    await expect.element(screen.getByText("Spain")).toBeVisible();
  });
});

describe("CompanyShow right column", () => {
  const summit: Partial<Company> = {
    id: 1,
    name: "Summit Ortho",
    address: "",
    city: "Denver",
    state_abbr: "CO",
    zipcode: "",
    country: "",
    website: "summitortho.example",
    phone_number: "(555) 010-0140",
    created_at: "2026-12-01T14:00:00.000Z",
    description: "Physician-owned group with four surgeons.",
    nb_deals: 2,
    vendor_arrangement: "outside_vendor",
    vendor_name: "Meridian Claims Law",
    vendor_type: "law_firm",
    vendor_handles: "NSA disputes",
    vendor_known: "Works on contingency.",
    vendor_source: "Learned on a call",
    vendor_learned_on: "2026-12-17",
    vendor_recorded_by: 0,
  };
  const pilot: Partial<Deal> = {
    id: 1,
    name: "Summit Ortho pilot",
    stage: "in-discussion",
    expected_closing_date: "2027-01-29",
    amount: 90720,
    cases_per_month: 60,
    win_rate_percent: 70,
    average_award: 1200,
    fee_percent: 15,
  };
  const addOn: Partial<Deal> = {
    id: 2,
    name: "Hand surgery add-on",
    stage: "initial",
    expected_closing_date: "2027-03-12",
    amount: 18000,
    fee_percent: 15,
  };

  const renderCompany = (
    company: Partial<Company>,
    {
      deals = [],
      path = "/companies/1/show",
      ...props
    }: { deals?: Partial<Deal>[]; path?: string } & Partial<
      Parameters<typeof StoryWrapper>[0]
    > = {},
  ) =>
    render(
      <StoryWrapper
        data={{
          companies: [
            buildCompany(company),
            buildCompany({ id: 9, name: "Clearpath", company_type: "rcm" }),
          ],
          deals: deals.map((deal) => buildDeal(deal)),
        }}
        initialEntries={[path]}
        {...props}
      >
        {null}
      </StoryWrapper>,
    );

  const buildDeals = (prefix: string, count: number): Partial<Deal>[] =>
    Array.from({ length: count }, (_, index) => ({
      id: index + 1,
      index,
      name: `${prefix} ${String(index + 1).padStart(2, "0")}`,
    }));

  const buildArchivedDeals = (count: number): Partial<Deal>[] =>
    buildDeals("Archived", count).map((deal) => ({
      ...deal,
      id: Number(deal.id) + 100,
      archived_at: "2026-12-01T09:00:00.000Z",
    }));

  // The activity panel links to the deals too, and stays mounted for a moment
  // after the switch to the deals tab.
  const dealsPanel = (
    screen: Awaited<ReturnType<typeof renderCompany>>,
    count: number,
  ) => screen.getByRole("tabpanel", { name: `${count} deals`, exact: true });

  const listedDeals = (panel: ReturnType<typeof dealsPanel>, prefix: string) =>
    panel.getByRole("link", { name: new RegExp(`^${prefix} \\d`) }).elements();

  const expectText = (region: string) =>
    expect.poll(
      () =>
        document.querySelector(`[data-region="${region}"]`)?.textContent ??
        null,
    );

  beforeEach(() => {
    mockIsMobile.mockReturnValue(false);
    vi.setSystemTime(new Date("2026-12-30T15:05:00.000Z"));
    return async () => {
      vi.useRealTimers();
      await i18nProvider.changeLocale("en");
    };
  });

  it("shows the deals with fee, stage, expected date and estimate, those in discussion first", async () => {
    const screen = await renderCompany(summit, { deals: [addOn, pilot] });

    await expectText("deals").toBeTruthy();
    await expect
      .element(screen.getByRole("link", { name: /Summit Ortho pilot 15%/ }))
      .toHaveAttribute("href", "/deals/1/show");
    await expectText("deals").toContain(
      "DealsSummit Ortho pilot15% of winsIn discussion, expected Jan 29. Est. $91K a year" +
        "Hand surgery add-on15% of winsInitial, expected Mar 12. Est. $18K a year",
    );
    await expect
      .element(
        screen.getByRole("img", {
          name: "Progress: In discussion, step 2 of 5",
        }),
      )
      .toBeInTheDocument();
  });

  it.each<[string, Partial<Deal>, string]>([
    ["no amount", { amount: null }, "No estimate yet"],
    ["the former default amount", { amount: 0 }, "No estimate yet"],
    [
      "an amount worked out as 0",
      { ...pilot, win_rate_percent: 0, amount: 0 },
      "Est. $0 a year",
    ],
    ["less than a thousand", { amount: 500 }, "Est. $500 a year"],
    ["more than a million", { amount: 1250400 }, "Est. $1.25M a year"],
  ])(
    "shows the estimate of a deal with %s on the overview and the deals tab",
    async (_, deal, expected) => {
      const screen = await renderCompany(
        { id: 1, nb_deals: 1 },
        { deals: [{ ...deal, id: 1, name: "Only deal" }] },
      );
      await expectText("deals").toContain(expected);

      await screen.getByRole("tab", { name: "1 deal" }).click();

      const link = screen.getByRole("link", { name: /^Only deal/ });
      await expect
        .poll(() => link.query()?.textContent)
        .toContain(`${expected}, Other`);
    },
  );

  it("leaves out the fee of a deal that has none", async () => {
    await renderCompany({ id: 1 }, { deals: [{ fee_percent: null }] });

    await expectText("deals").toContain("Acme deal");
    await expectText("deals").not.toContain("of wins");
  });

  it.each<[string, Partial<Deal>, string, string]>([
    [
      "signed",
      { stage: "won", signed_on: "2026-12-19" },
      "Won, signed Dec 19.",
      "Progress: Won, step 3 of 5",
    ],
    [
      "onboarded",
      { stage: "won", signed_on: "2026-12-19", onboarded_on: "2026-12-28" },
      "Won, onboarded Dec 28.",
      "Progress: Onboarded, step 4 of 5",
    ],
    [
      "used",
      {
        stage: "won",
        onboarded_on: "2026-12-28",
        first_used_on: "2026-12-29",
      },
      "Won, in use since Dec 29.",
      "Progress: First use, step 5 of 5",
    ],
  ])("shows how far a %s deal is", async (_, deal, status, progress) => {
    const screen = await renderCompany({ id: 1 }, { deals: [deal] });

    await expectText("deals").toContain(status);
    await expect
      .element(screen.getByRole("img", { name: progress, exact: true }))
      .toBeInTheDocument();
  });

  it("shows why a deal was lost, without progress", async () => {
    const screen = await renderCompany(
      { id: 1 },
      { deals: [{ stage: "lost", lost_reason: "Chose another vendor." }] },
    );

    await expectText("deals").toContain("Lost, Chose another vendor. Est.");
    await expect
      .element(screen.getByRole("img", { name: /Progress/ }))
      .not.toBeInTheDocument();
  });

  it("shows five deals without the archived one, and opens the deals tab for the rest", async () => {
    const deals = Array.from({ length: 6 }, (_, index) => ({
      id: index + 1,
      index,
      name: `Deal ${index + 1}`,
    }));
    const archived = {
      id: 7,
      name: "Archived deal",
      archived_at: "2026-12-01T09:00:00.000Z",
    };
    const screen = await renderCompany(
      { id: 1, nb_deals: 7 },
      { deals: [...deals, archived] },
    );
    await expectText("deals").toContain("Deal 5");
    await expectText("deals").not.toContain("Deal 6");
    await expectText("deals").not.toContain("Archived deal");

    await screen.getByRole("link", { name: "View all deals (6)" }).click();

    await expect
      .element(dealsPanel(screen, 6).getByRole("link", { name: /^Deal 6/ }))
      .toBeVisible();
  });

  it("reaches all the deals the card counts when archived ones would fill the page", async () => {
    const screen = await renderCompany(
      { id: 1, nb_deals: 26 },
      { deals: [...buildDeals("Deal", 6), ...buildArchivedDeals(20)] },
    );

    await screen.getByRole("link", { name: "View all deals (6)" }).click();

    const panel = dealsPanel(screen, 6);
    await expect.poll(() => listedDeals(panel, "Deal")).toHaveLength(6);
    expect(listedDeals(panel, "Archived")).toHaveLength(0);
    await expect
      .element(screen.getByRole("tab", { name: "6 deals" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("link", { name: "Go to next page" }))
      .not.toBeInTheDocument();
  });

  it("reaches the deals past the first page", async () => {
    const screen = await renderCompany(
      { id: 1, nb_deals: 26 },
      { deals: buildDeals("Deal", 26) },
    );
    await screen.getByRole("link", { name: "View all deals (26)" }).click();
    const panel = dealsPanel(screen, 26);
    await expect.poll(() => listedDeals(panel, "Deal")).toHaveLength(25);

    await screen.getByRole("link", { name: "Go to next page" }).click();

    await expect
      .element(panel.getByRole("link", { name: /^Deal 26/ }))
      .toBeVisible();
    expect(listedDeals(panel, "Deal")).toHaveLength(1);
  });

  it("says that a company with only archived deals has none on the deals tab", async () => {
    const screen = await renderCompany(
      { id: 1, nb_deals: 2 },
      { deals: buildArchivedDeals(2), path: "/companies/1/show/deals" },
    );

    await expect.element(screen.getByText("No deals yet.")).toBeVisible();
    await expect
      .element(screen.getByRole("tab", { name: /deal/ }))
      .not.toBeInTheDocument();
  });

  it("says that a company has no deals", async () => {
    await renderCompany({ id: 1 });

    await expectText("deals").toContain("No deals yet.");
  });

  it("loads the deals again after a failure", { timeout: 30000 }, async () => {
    let isFailing = true;
    const screen = await renderCompany(
      { id: 1 },
      {
        dataProvider: {
          getManyReference: async () => {
            if (isFailing) throw new Error("raw error");
            return { data: [buildDeal()] as any[], total: 1 };
          },
        },
      },
    );
    await expect
      .element(screen.getByText("Deals could not be loaded."), {
        timeout: 20000,
      })
      .toBeVisible();

    isFailing = false;
    await screen.getByRole("button", { name: "Retry" }).click();

    await expect
      .element(screen.getByRole("link", { name: /Acme deal/ }))
      .toBeVisible();
  });

  it("shows what we know about the current vendor and where we learned it", async () => {
    const screen = await renderCompany(summit);

    await expectText("current-vendor").toMatch(
      /^Current vendorEditNSA disputesMeridian Claims LawLaw firmWorks on contingency\.Learned on a call, Dec 17, Jane DoeFor our own context\. Nothing is connected to this vendor\.$/,
    );
    await expect
      .element(screen.getByRole("link", { name: "Meridian Claims Law" }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("link", { name: "Edit" }).first())
      .toHaveAttribute("href", "/companies/1");
  });

  it.each([
    ["the recorded name", "Clearpath RCM", "Clearpath RCM"],
    ["the company name when none was recorded", null, "Clearpath"],
  ])(
    "links a vendor we track to its company with %s",
    async (_, vendor_name, name) => {
      const screen = await renderCompany({
        ...summit,
        vendor_name,
        vendor_company_id: 9,
      });

      await expect
        .element(screen.getByRole("link", { name, exact: true }))
        .toHaveAttribute("href", "/companies/9/show");
    },
  );

  it("shows that a provider handles disputes in house", async () => {
    await renderCompany({ id: 1, vendor_arrangement: "in_house" });

    await expectText("current-vendor").toContain(
      "In houseFor our own context. Nothing is connected to this vendor.",
    );
  });

  it.each([undefined, null, "not_known" as const])(
    "asks for the vendor when the arrangement is %s",
    async (vendor_arrangement) => {
      const screen = await renderCompany({ id: 1, vendor_arrangement });

      await expectText("not-known-yet").toContain(
        "We do not know who handles their billing or NSA disputes.",
      );
      await expect
        .element(screen.getByRole("link", { name: "Add what you know" }))
        .toHaveAttribute("href", "/companies/1");
      await expectText("current-vendor").toBeNull();
    },
  );

  it("shows no vendor card on an RCM company", async () => {
    const screen = await renderCompany({ id: 1, company_type: "rcm" });

    await expectText("details").toBeTruthy();
    await expect
      .element(screen.getByRole("heading", { name: "Current vendor" }))
      .not.toBeInTheDocument();
  });

  it("lists the details and the description", async () => {
    const screen = await renderCompany(summit);

    await expectText("details").toMatch(
      /^DetailsEditWebsitesummitortho\.examplePhone\(555\) 010-0140AddressDenver, COAccount managerJane DoeAddedDec 1$/,
    );
    await expect
      .element(screen.getByRole("link", { name: "summitortho.example" }))
      .toHaveAttribute("href", "https://summitortho.example");
    await expectText("about").toContain(
      "AboutPhysician-owned group with four surgeons.",
    );
  });

  it("writes a full address on one line, and shows no About card without a description", async () => {
    await renderCompany({ id: 1 });

    await expectText("details").toContain(
      "1 Infinite Loop, Cupertino, CA 95014, USA",
    );
    await expectText("about").toBeNull();
  });

  it("speaks French", async () => {
    await i18nProvider.changeLocale("fr");
    await renderCompany(summit, { deals: [pilot], i18nProvider });

    await expectText("deals").toMatch(
      /15 % des dossiers gagnés.*prévue le 29 janv\.\. Est\. 91\sk\s\$ par an/,
    );
    await expectText("current-vendor").toContain("Prestataire actuel");
  });

  it.each([768, 1024, 1440, 1920])(
    "does not scroll sideways at %i px",
    async (width) => {
      await page.viewport(width, 900);
      onTestFinished(() => page.viewport(1280, 800));
      const long = "Unbroken".repeat(30);

      await renderCompany(
        { ...summit, vendor_name: long, description: long },
        { deals: [{ ...pilot, name: long }] },
      );

      await expectText("about").toBeTruthy();
      await expectText("deals").toContain(long);
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
    },
  );
});

describe("CompanyShow account roster and billing links", () => {
  type Row = Record<string, unknown>;

  const GROUP = 1;
  const FIRM = 2;
  const group = buildCompany({ id: GROUP, name: "Test Group", nb_contacts: 1 });
  const firm = buildCompany({ id: FIRM, name: "Test Firm", nb_contacts: 1 });
  const doctor = buildContact({
    id: 11,
    company_id: GROUP,
    first_name: "Avery",
    last_name: "Test",
    title: "Surgeon",
  });
  const manager = buildContact({
    id: 12,
    company_id: FIRM,
    first_name: "Casey",
    last_name: "Sample",
    title: "Lead",
  });
  const initialConfig = { ...config };

  let tables: Record<string, Row[]>;
  let writes: string[];
  let failingTable: string | null;

  const reply = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });

  const fakePostgrest = async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    const { pathname, searchParams } = new URL(String(input));
    const table = pathname.split("/").pop()!;
    const method = init?.method ?? "GET";
    if (table === failingTable) {
      return reply(500, { code: "XX000", message: "raw error" });
    }
    if (method !== "GET") writes.push(`${method} ${table}`);
    if (method === "POST") {
      tables[table] = [...tables[table], JSON.parse(String(init?.body))];
      return new Response(null, { status: 201 });
    }
    const isMatch = (row: Row) =>
      Object.entries(row).every(([column, value]) => {
        const [, operator, operand] =
          searchParams.get(column)?.match(/^(eq|neq|in)\.(.*)$/) ?? [];
        if (operator === "eq") return String(value) === operand;
        if (operator === "neq") return String(value) !== operand;
        if (operator === "in") {
          return operand.slice(1, -1).split(",").includes(String(value));
        }
        return true;
      });
    if (method === "DELETE") {
      tables[table] = tables[table].filter((row) => !isMatch(row));
      return new Response(null, { status: 204 });
    }
    return reply(200, tables[table].filter(isMatch));
  };

  const renderPage = (path: string) =>
    render(
      <StoryWrapper
        data={{ companies: [group, firm], contacts: [doctor, manager] }}
        initialEntries={[path]}
      >
        {null}
      </StoryWrapper>,
    );

  type Screen = Awaited<ReturnType<typeof renderPage>>;

  // Keeps the roster of one account pending, while its billing links still load.
  const holdRoster = (companyId: number) => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    vi.stubGlobal(
      "fetch",
      async (...args: Parameters<typeof fakePostgrest>) => {
        const { searchParams } = new URL(String(args[0]));
        if (searchParams.get("company_id") === `eq.${companyId}`) await gate;
        return fakePostgrest(...args);
      },
    );
    return () => release();
  };

  const rosterLoading = (screen: Screen) =>
    screen.getByRole("status", { name: "Loading...", exact: true });

  // Waits for the new page, or the next click could land on the previous one.
  const openLinkedAccount = async (screen: Screen, name: string) => {
    await screen.getByRole("region").getByRole("link", { name }).click();
    await expect
      .element(screen.getByRole("heading", { name, exact: true }))
      .toBeVisible();
  };

  const billingFirms = (screen: Screen) =>
    screen.getByRole("region", { name: "Billing / RCM firms" });

  const linkFirm = async (screen: Screen) => {
    await screen.getByRole("combobox", { name: "Company" }).click();
    await screen.getByRole("option", { name: "Test Firm" }).click();
    await screen.getByRole("button", { name: "Link", exact: true }).click();
    await expect
      .element(billingFirms(screen).getByRole("link", { name: "Test Firm" }))
      .toBeVisible();
  };

  const unlinkFirm = async (screen: Screen) => {
    await screen.getByRole("button", { name: "Unlink Test Firm" }).click();
    await expect
      .element(screen.getByText("No billing or RCM firm is linked yet."))
      .toBeVisible();
  };

  beforeEach(() => {
    config.supabaseUrl = "http://localhost:54321";
    config.supabasePublishableKey = "test-key";
    tables = {
      companies: [group, firm].map(({ id, name }) => ({ id, name })),
      contacts_summary: [doctor, manager],
      contact_company_memberships: [
        { contact_id: doctor.id, company_id: GROUP, role: "doctor" },
        { contact_id: manager.id, company_id: GROUP, role: "rcm_manager" },
      ],
      rcm_practice_links: [],
    };
    writes = [];
    failingTable = null;
    vi.stubGlobal("fetch", fakePostgrest);
    return async () => {
      vi.unstubAllGlobals();
      config.supabaseUrl = initialConfig.supabaseUrl;
      config.supabasePublishableKey = initialConfig.supabasePublishableKey;
      config.isDemo = initialConfig.isDemo;
      await page.viewport(1280, 800);
    };
  });

  describe.each([
    { device: "desktop", isMobile: false, width: 1280, height: 800 },
    { device: "mobile", isMobile: true, width: 390, height: 844 },
  ])("on $device", ({ isMobile, width, height }) => {
    const showPath = `/companies/${GROUP}/show`;
    const rosterPath = isMobile ? showPath : `${showPath}/contacts`;

    beforeEach(async () => {
      mockIsMobile.mockReturnValue(isMobile);
      await page.viewport(width, height);
    });

    // A company opened from a link starts on the desktop Activity tab.
    const openRoster = async (screen: Screen) => {
      if (!isMobile)
        await screen.getByRole("tab", { name: /contact/i }).click();
    };

    it("lists each contact once with a readable role", async () => {
      const screen = await renderPage(rosterPath);

      const doctorLink = screen.getByRole("link", { name: /Avery Test/ });
      await expect
        .element(doctorLink.getByText("Doctor", { exact: true }))
        .toBeVisible();
      await expect
        .element(doctorLink)
        .toHaveAttribute("href", `/contacts/${doctor.id}/show`);
      await expect
        .element(
          screen
            .getByRole("link", { name: /Casey Sample/ })
            .getByText("RCM manager", { exact: true }),
        )
        .toBeVisible();
      expect(doctorLink.elements()).toHaveLength(1);
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
    });

    it("explains that the roster is empty", async () => {
      tables.contacts_summary = [];
      tables.contact_company_memberships = [];

      const screen = await renderPage(rosterPath);

      await expect.element(screen.getByText("No contacts found")).toBeVisible();
    });

    it("shows a loading state until the roster arrives", async () => {
      let respond = () => {};
      const gate = new Promise<void>((resolve) => (respond = resolve));
      vi.stubGlobal("fetch", async (...args: Parameters<typeof fetch>) => {
        await gate;
        return fakePostgrest(...args);
      });
      const screen = await renderPage(rosterPath);
      const loading = screen.getByRole("status", {
        name: "Loading...",
        exact: true,
      });
      await expect.element(loading).toBeVisible();
      await expect
        .element(screen.getByText("No contacts found"))
        .not.toBeInTheDocument();

      respond();

      await expect
        .element(screen.getByRole("link", { name: /Avery Test/ }))
        .toBeVisible();
      await expect.element(loading).not.toBeInTheDocument();
    });

    it(
      "recovers from a failed roster with Retry",
      { timeout: 30000 },
      async () => {
        failingTable = "contact_company_memberships";
        const screen = await renderPage(rosterPath);
        // React Query retries three times before it reports the error.
        await expect
          .element(
            screen
              .getByRole("alert")
              .filter({ hasText: "Error loading contacts" }),
            { timeout: 20000 },
          )
          .toBeVisible();

        failingTable = null;
        await screen.getByRole("button", { name: "Retry" }).click();

        await expect
          .element(screen.getByRole("link", { name: /Avery Test/ }))
          .toBeVisible();
        await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
      },
    );

    it("shows only the loading state when an empty account leads to a pending one", async () => {
      tables.rcm_practice_links = [
        { rcm_company_id: FIRM, practice_company_id: GROUP },
      ];
      tables.contacts_summary = [doctor];
      tables.contact_company_memberships = [];
      const releaseRoster = holdRoster(GROUP);
      const screen = await renderPage(rosterPath);
      await openLinkedAccount(screen, "Test Firm");
      await openRoster(screen);
      await expect.element(screen.getByText("No contacts found")).toBeVisible();

      await openLinkedAccount(screen, "Test Group");
      await openRoster(screen);

      await expect.element(rosterLoading(screen)).toBeVisible();
      await expect
        .element(screen.getByText("No contacts found"))
        .not.toBeInTheDocument();

      releaseRoster();

      await expect
        .element(screen.getByRole("link", { name: /Avery Test/ }))
        .toBeVisible();
      await expect.element(rosterLoading(screen)).not.toBeInTheDocument();
    });

    it(
      "hides the contacts of the previous account when the next roster fails",
      { timeout: 30000 },
      async () => {
        tables.rcm_practice_links = [
          { rcm_company_id: FIRM, practice_company_id: GROUP },
        ];
        const releaseRoster = holdRoster(FIRM);
        const firmPath = rosterPath.replace(`/${GROUP}/`, `/${FIRM}/`);
        const screen = await renderPage(firmPath);
        const previousContact = screen.getByRole("link", {
          name: /Avery Test/,
        });
        await openLinkedAccount(screen, "Test Group");
        await openRoster(screen);
        await expect.element(previousContact).toBeVisible();

        await openLinkedAccount(screen, "Test Firm");
        await openRoster(screen);
        failingTable = "contact_company_memberships";
        releaseRoster();

        // React Query retries three times before it reports the error.
        await expect
          .element(
            screen
              .getByRole("alert")
              .filter({ hasText: "Error loading contacts" }),
            { timeout: 20000 },
          )
          .toBeVisible();
        await expect.element(previousContact).not.toBeInTheDocument();
      },
    );

    it("links and unlinks a billing firm without touching other records", async () => {
      const screen = await renderPage(showPath);
      await expect
        .element(screen.getByText("No client practice is linked yet."))
        .toBeVisible();

      await linkFirm(screen);
      expect(tables.rcm_practice_links).toEqual([
        { rcm_company_id: FIRM, practice_company_id: GROUP },
      ]);
      await unlinkFirm(screen);

      expect(tables.rcm_practice_links).toEqual([]);
      expect(writes).toEqual([
        "POST rcm_practice_links",
        "DELETE rcm_practice_links",
      ]);
    });

    it("shows the practice on the page of its billing firm", async () => {
      tables.rcm_practice_links = [
        { rcm_company_id: FIRM, practice_company_id: GROUP },
      ];
      const screen = await renderPage(showPath);

      await billingFirms(screen).getByRole("link").click();

      await expect
        .element(
          screen
            .getByRole("region", { name: "Client practices" })
            .getByRole("link", { name: "Test Group" }),
        )
        .toBeVisible();
    });

    it("keeps the demo data provider away from Supabase", async () => {
      config.isDemo = true;
      const requests = vi.fn(fakePostgrest);
      vi.stubGlobal("fetch", requests);

      const screen = await renderPage(rosterPath);

      await expect
        .element(screen.getByRole("link", { name: /Avery Test/ }))
        .toBeVisible();
      await expect
        .element(screen.getByRole("heading", { name: "Billing relationships" }))
        .not.toBeInTheDocument();
      expect(requests).not.toHaveBeenCalled();
    });
  });

  it("counts the roster members in the desktop contacts tab", async () => {
    mockIsMobile.mockReturnValue(false);

    const screen = await renderPage(`/companies/${GROUP}/show`);

    await expect
      .element(screen.getByRole("tab", { name: "2 contacts" }))
      .toBeVisible();
  });

  it("sorts the desktop roster", async () => {
    mockIsMobile.mockReturnValue(false);
    const screen = await renderPage(`/companies/${GROUP}/show/contacts`);
    const contactNames = () =>
      screen
        .getByRole("link", { name: /Avery Test|Casey Sample/ })
        .elements()
        .map(({ textContent }) => textContent?.match(/Avery|Casey/)?.[0]);
    await expect.poll(contactNames).toEqual(["Casey", "Avery"]);

    await screen.getByRole("button", { name: /Sort by/ }).click();
    await screen.getByRole("menuitem", { name: /First name/ }).click();

    await expect.poll(contactNames).toEqual(["Avery", "Casey"]);
  });

  it("links from the edit form without submitting it", async () => {
    mockIsMobile.mockReturnValue(false);
    const screen = await renderPage(`/companies/${GROUP}`);
    const name = screen.getByRole("textbox", { name: /Company name/ });
    await expect.element(name).toHaveValue("Test Group");
    await name.fill("Unsaved name");

    await linkFirm(screen);
    await unlinkFirm(screen);

    await expect.element(name).toHaveValue("Unsaved name");
    await expect
      .element(screen.getByRole("button", { name: "Save company" }))
      .toBeEnabled();
  });

  it("offers no billing links before the company exists", async () => {
    mockIsMobile.mockReturnValue(false);

    const screen = await renderPage("/companies/create");

    await expect
      .element(screen.getByRole("button", { name: "Create Company" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("heading", { name: "Billing relationships" }))
      .not.toBeInTheDocument();
  });
});
