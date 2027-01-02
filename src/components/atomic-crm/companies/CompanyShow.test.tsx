import { memoryStore } from "ra-core";
import { useState } from "react";
import { useLocation } from "react-router";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import {
  buildCompany,
  buildContact,
  buildDeal,
  buildDealWithRequiredFieldsOnly,
  buildFile,
  createCrmDb,
  StoryWrapper,
} from "@/test/StoryWrapper";
import { createDataProvider } from "../providers/fakerest";
import { i18nProvider } from "../providers/commons/i18nProvider";
import { config } from "../root/config";
import { CONFIGURATION_STORE_KEY } from "../root/ConfigurationContext";
import type { Company, Contact, Deal, ProspectChannelStatus } from "../types";
import { AccountLinksDialog } from "./AccountLinks";
import { CompanyContactsTable, CompanyRoster } from "./CompanyRoster";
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

    // The activity list below links the same people.
    const contacts = screen.getByRole("table", { name: "Contacts at Acme" });
    await expect.element(contacts).toBeVisible();
    await expect
      .element(contacts.getByRole("link", { name: /Ada Lovelace/ }))
      .toHaveAttribute("href", "/contacts/1/show");
    await expect
      .element(contacts.getByRole("link", { name: /Grace Hopper/ }))
      .toHaveAttribute("href", "/contacts/2/show");
    await expect
      .element(screen.getByRole("link", { name: /Alan Turing/ }))
      .not.toBeInTheDocument();
  });

  it("says that the company has no contacts", async () => {
    const screen = await render(
      <StoryWrapper
        data={{ companies: [buildCompany({ id: 1, nb_contacts: 0 })] }}
      >
        <CompanyShow resource="companies" id={1} />
      </StoryWrapper>,
    );

    await expect.element(screen.getByText("No contacts found")).toBeVisible();
    await expect.element(screen.getByRole("table")).not.toBeInTheDocument();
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
      .element(screen.getByRole("button", { name: "Activity" }))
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
    sector: "Orthopedics",
    size: 50,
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

  const listedDeals = (
    screen: Awaited<ReturnType<typeof renderCompany>>,
    prefix: string,
  ) =>
    screen.getByRole("link", { name: new RegExp(`^${prefix} \\d`) }).elements();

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

      await screen.getByRole("button", { name: "Deals 1" }).click();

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
      .element(screen.getByRole("link", { name: /^Deal 6/ }))
      .toBeVisible();
  });

  it("reaches all the deals the card counts when archived ones would fill the page", async () => {
    const screen = await renderCompany(
      { id: 1, nb_deals: 26 },
      { deals: [...buildDeals("Deal", 6), ...buildArchivedDeals(20)] },
    );

    await screen.getByRole("link", { name: "View all deals (6)" }).click();

    await expect.poll(() => listedDeals(screen, "Deal")).toHaveLength(6);
    expect(listedDeals(screen, "Archived")).toHaveLength(0);
    await expect
      .element(screen.getByRole("button", { name: "Deals 6" }))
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
    await expect.poll(() => listedDeals(screen, "Deal")).toHaveLength(25);

    await screen.getByRole("link", { name: "Go to next page" }).click();

    await expect
      .element(screen.getByRole("link", { name: /^Deal 26/ }))
      .toBeVisible();
    expect(listedDeals(screen, "Deal")).toHaveLength(1);
  });

  it("says that a company with only archived deals has none on the deals tab", async () => {
    const screen = await renderCompany(
      { id: 1, nb_deals: 2 },
      { deals: buildArchivedDeals(2), path: "/companies/1/show/deals" },
    );

    await expect.element(screen.getByText("No deals yet.")).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Deals 0" }))
      .toBeVisible();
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
          getManyReference: async (resource) => {
            if (resource !== "deals") return { data: [], total: 0 };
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
      .element(
        screen
          .getByRole("group", { name: "Current vendor" })
          .getByRole("button", { name: "Edit" }),
      )
      .toBeVisible();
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
        .element(screen.getByRole("button", { name: "Add what you know" }))
        .toBeVisible();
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

  it("introduces an RCM company by place and size, and lists no address", async () => {
    await renderCompany({
      ...summit,
      company_type: "rcm",
      city: "Austin",
      state_abbr: "TX",
      size: 250,
    });

    await expectText("header").toMatch(
      /RCM companyAustin, TX, 50 to 249 employeesAdd contact/,
    );
    await expectText("details").toMatch(
      /^DetailsEditWebsitesummitortho\.examplePhone\(555\) 010-0140Account managerJane DoeAddedDec 1$/,
    );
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
    const screen = await renderCompany(summit, {
      deals: [pilot],
      i18nProvider,
    });

    await expectText("deals").toMatch(
      /15 % des dossiers gagnés.*prévue le 29 janv\.\. Est\. 91\sk\s\$ par an/,
    );
    await expectText("current-vendor").toContain("Prestataire actuel");
    await expectText("header").toContain(
      "Orthopedics à Denver, CO, 10 à 49 employés",
    );
    await expect
      .element(screen.getByRole("button", { name: "Affaires 1" }))
      .toBeVisible();
    await expectText("tabs").toBe(
      "Vue d'ensembleContacts 0Affaires 1ActivitéFichiers 0",
    );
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

describe("CompanyShow Overview layout", () => {
  const PHONE = { isMobile: true, width: 390, height: 844 };
  const DESKTOP = { isMobile: false, width: 1440, height: 1270 };
  const QUERY_RETRIES_TIMEOUT_MS = 20000;
  const ONE_LINE_CHIP_HEIGHT = 24;
  const LONG = "Unbroken".repeat(12);
  const summit = buildCompany({
    id: 1,
    name: "Summit Ortho",
    website: "summitortho.example",
    description: "Physician-owned group with four surgeons.",
    vendor_arrangement: "outside_vendor",
    vendor_name: "Meridian Claims Law",
    vendor_type: "law_firm",
  });
  const buildPeople = (count: number) =>
    Array.from({ length: count }, (_, index) =>
      buildContact({
        id: index + 1,
        company_id: 1,
        first_name: "Person",
        last_name: `${index + 1}`,
        last_seen: `2025-01-${20 - index}T10:00:00.000Z`,
      }),
    );

  const region = (name: string) =>
    document.querySelector<HTMLElement>(`[data-region="${name}"]`);
  const boxOf = (name: string) => region(name)!.getBoundingClientRect();
  const waitForRegions = (names: string[]) =>
    expect
      .poll(() => names.filter((name) => !region(name)?.offsetHeight))
      .toEqual([]);
  const expectInOrder = (names: string[]) => {
    const boxes = names.map(boxOf);
    boxes.slice(1).forEach(({ top }, index) => {
      expect(top).toBeGreaterThanOrEqual(boxes[index].bottom);
    });
    expect(new Set(boxes.map(({ left }) => left)).size).toBe(1);
  };

  const renderOverview = async (
    { isMobile, width, height }: typeof PHONE,
    {
      company = summit,
      contacts = buildPeople(4),
      ...props
    }: { company?: Company; contacts?: Contact[] } & Partial<
      Parameters<typeof StoryWrapper>[0]
    > = {},
  ) => {
    mockIsMobile.mockReturnValue(isMobile);
    await page.viewport(width, height);
    return render(
      <StoryWrapper
        data={{
          companies: [{ ...company, nb_contacts: contacts.length }],
          contacts,
          deals: [buildDeal()],
        }}
        initialEntries={["/companies/1/show"]}
        {...props}
      >
        {null}
      </StoryWrapper>,
    );
  };

  beforeEach(() => async () => {
    await page.viewport(1280, 800);
    await i18nProvider.changeLocale("en");
  });

  it("shows contacts and activity left of the deals, vendor, details and about cards at 1440 px", async () => {
    const leftColumn = ["contacts", "recent-activity"];
    const rightColumn = ["deals", "current-vendor", "details", "about"];
    await renderOverview(DESKTOP);

    await waitForRegions(["header", "tabs", ...leftColumn, ...rightColumn]);

    expectInOrder(leftColumn);
    expectInOrder(rightColumn);
    expect(boxOf("contacts").top).toBe(boxOf("deals").top);
    expect(boxOf("deals").left - boxOf("contacts").right).toBeCloseTo(24);
  });

  it.each([
    { device: "desktop", size: DESKTOP },
    { device: "a phone", size: PHONE },
  ])(
    "shows who uses an RCM company between its deals and details on $device",
    async ({ size }) => {
      const regions = ["deals", "providers-using", "details"];
      await renderOverview(size, {
        data: {
          companies: [
            buildCompany({ id: 1, company_type: "rcm" }),
            buildCompany({ id: 2, name: LONG, vendor_company_id: 1 }),
          ],
          deals: [buildDeal()],
        },
      });

      await waitForRegions(regions);

      expectInOrder(regions);
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(
        size.width,
      );
    },
  );

  it("stacks every region in one column on a phone", async () => {
    const regions = [
      "header",
      "tabs",
      "contacts",
      "deals",
      "current-vendor",
      "details",
      "about",
      "recent-activity",
    ];
    await renderOverview(PHONE);

    await waitForRegions(regions);

    expectInOrder(regions);
  });

  it.each([320, 390, 768, 1280, 1920])(
    "never scrolls sideways at %i px",
    async (width) => {
      await renderOverview(
        { isMobile: width < 768, width, height: 900 },
        {
          company: {
            ...summit,
            website: `${LONG}.example`,
            vendor_name: LONG,
            description: LONG,
          },
          contacts: buildPeople(1).map((contact) => ({
            ...contact,
            last_name: LONG,
            title: LONG,
          })),
        },
      );
      await waitForRegions(["contacts", "deals", "about", "recent-activity"]);

      const overflowing = [
        ...document.querySelectorAll("[data-region], [data-region] *"),
      ].filter((element) => element.getBoundingClientRect().right > width);

      expect(overflowing).toEqual([]);
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
    },
  );

  it.each([
    { device: "desktop", size: DESKTOP },
    { device: "a phone", size: PHONE },
  ])(
    "shows five contacts and leads to the others on $device",
    async ({ size }) => {
      const screen = await renderOverview(size, { contacts: buildPeople(6) });
      const people = screen.getByRole("rowheader");
      await expect.element(people).toHaveLength(5);

      await screen.getByRole("link", { name: "View all contacts (6)" }).click();

      await expect.element(people).toHaveLength(6);
      await expect
        .element(screen.getByRole("button", { name: "Contacts 6" }))
        .toHaveAttribute("aria-current", "true");
    },
  );

  it("shows only names and statuses in the contacts table of a narrow phone", async () => {
    const screen = await renderOverview(
      { ...PHONE, width: 320 },
      {
        contacts: buildPeople(1).map((contact) => ({
          ...contact,
          status: "in-contract",
        })),
      },
    );

    await expect.element(screen.getByRole("columnheader")).toHaveLength(2);
    await expect
      .element(screen.getByRole("columnheader", { name: "Name" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("columnheader", { name: "Status" }))
      .toBeVisible();
    const chip = screen.getByText("In contract", { exact: true }).element();
    expect(chip.getBoundingClientRect().height).toBe(ONE_LINE_CHIP_HEIGHT);
  });

  it("offers to add the vendor on a phone when none is recorded", async () => {
    const screen = await renderOverview(PHONE, {
      company: { ...summit, vendor_arrangement: null },
    });

    await expect
      .element(screen.getByRole("button", { name: "Add what you know" }))
      .toBeVisible();
    expect(region("not-known-yet")).not.toBeNull();
    expect(region("current-vendor")).toBeNull();
  });

  it.each([
    { device: "desktop", size: DESKTOP },
    { device: "a phone", size: PHONE },
  ])("shows that the company is loading on $device", async ({ size }) => {
    const screen = await renderOverview(size, {
      dataProvider: { getOne: () => new Promise(() => {}) },
    });

    await expect
      .element(screen.getByRole("status", { name: "Loading...", exact: true }))
      .toBeVisible();
  });

  it.each([
    {
      locale: "en",
      size: DESKTOP,
      message: "Company could not be loaded.",
      retry: "Retry",
    },
    {
      locale: "fr",
      size: PHONE,
      message: "Impossible de charger l'entreprise.",
      retry: "Réessayer",
    },
  ])(
    "explains a company that failed to load and tries again ($locale)",
    { timeout: 30000 },
    async ({ locale, size, message, retry }) => {
      await i18nProvider.changeLocale(locale);
      let isFailing = true;
      const provider = createDataProvider({
        db: createCrmDb({ companies: [summit] }),
        silent: true,
      });
      const screen = await renderOverview(size, {
        i18nProvider,
        dataProvider: {
          getOne: async (resource, params) => {
            if (isFailing && resource === "companies") throw new Error("raw");
            return provider.getOne(resource, params);
          },
        },
      });
      await expect
        .element(screen.getByRole("alert").filter({ hasText: message }), {
          timeout: QUERY_RETRIES_TIMEOUT_MS,
        })
        .toBeVisible();

      isFailing = false;
      await screen.getByRole("button", { name: retry }).click();

      await expect
        .element(screen.getByRole("heading", { name: "Summit Ortho" }))
        .toBeVisible();
      await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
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

  const renderPage = (
    path: string,
    props: Partial<Parameters<typeof StoryWrapper>[0]> = {},
  ) =>
    render(
      <StoryWrapper
        data={{ companies: [group, firm], contacts: [doctor, manager] }}
        initialEntries={[path]}
        {...props}
      >
        {props.children ?? null}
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

  const linksDialog = (screen: Screen) =>
    screen.getByRole("dialog", { name: "Billing relationships" });

  const openBillingLinks = async (screen: Screen) => {
    await screen.getByRole("button", { name: "More company actions" }).click();
    await screen
      .getByRole("menuitem", { name: "Billing relationships" })
      .click();
    await expect.element(linksDialog(screen)).toBeVisible();
  };

  // Waits for the new page, or the next click could land on the previous one.
  const openLinkedAccount = async (screen: Screen, name: string) => {
    await openBillingLinks(screen);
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
      crm_files: [],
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
    const rosterPath = `${showPath}/contacts`;

    beforeEach(async () => {
      mockIsMobile.mockReturnValue(isMobile);
      await page.viewport(width, height);
    });

    // A company opened from a link starts on the Overview tab.
    const openRoster = (screen: Screen) =>
      screen.getByRole("button", { name: /^Contacts \d/ }).click();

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

    it("lists a contact without any activity after the recent ones", async () => {
      tables.contacts_summary = [
        { ...doctor, last_seen: null },
        { ...manager, last_seen: "2026-12-09T14:00:00+00:00" },
      ];

      const screen = await renderPage(rosterPath);

      await expect
        .poll(() =>
          screen
            .getByRole("link", { name: /Avery Test|Casey Sample/ })
            .elements()
            .map(({ textContent }) => textContent?.match(/Avery|Casey/)?.[0]),
        )
        .toEqual(["Casey", "Avery"]);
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

    it("opens the billing links from the header menu and links and unlinks a firm without touching other records", async () => {
      const screen = await renderPage(showPath);
      await openBillingLinks(screen);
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

      await userEvent.keyboard("{Escape}");

      await expect.element(linksDialog(screen)).not.toBeInTheDocument();
      await expect
        .element(screen.getByRole("button", { name: "More company actions" }))
        .toHaveFocus();
    });

    it("shows the practice on the page of its billing firm", async () => {
      tables.rcm_practice_links = [
        { rcm_company_id: FIRM, practice_company_id: GROUP },
      ];
      const screen = await renderPage(showPath);

      await openLinkedAccount(screen, "Test Firm");
      await openBillingLinks(screen);

      await expect
        .element(
          screen
            .getByRole("region", { name: "Client practices" })
            .getByRole("link", { name: "Test Group" }),
        )
        .toBeVisible();
    });

    it("keeps the demo away from Supabase and hides the company actions menu", async () => {
      config.isDemo = true;
      const requests = vi.fn(fakePostgrest);
      vi.stubGlobal("fetch", requests);

      const screen = await renderPage(rosterPath);

      await expect
        .element(screen.getByRole("link", { name: /Avery Test/ }))
        .toBeVisible();
      await expect
        .element(screen.getByRole("button", { name: "More company actions" }))
        .not.toBeInTheDocument();
      expect(requests).not.toHaveBeenCalled();
    });
  });

  it("lists on an RCM company the providers from our intel, not its linked practices", async () => {
    mockIsMobile.mockReturnValue(false);
    tables.rcm_practice_links = [
      { rcm_company_id: FIRM, practice_company_id: GROUP },
    ];
    const screen = await renderPage(`/companies/${FIRM}/show`, {
      data: {
        companies: [
          group,
          { ...firm, company_type: "rcm" },
          buildCompany({
            id: 3,
            name: "Bayline Surgical",
            vendor_company_id: FIRM,
          }),
        ],
        contacts: [manager],
      },
    });
    await expect
      .element(screen.getByRole("link", { name: "Bayline Surgical" }))
      .toBeVisible();

    await openBillingLinks(screen);

    await expect
      .element(
        screen
          .getByRole("region", { name: "Client practices" })
          .getByRole("link", { name: "Test Group" }),
      )
      .toBeVisible();
    const providers = document.querySelector('[data-region="providers-using"]');
    expect(providers?.textContent).toContain("Bayline Surgical");
    expect(providers?.textContent).not.toContain("Test Group");
  });

  describe("header and tabs", () => {
    const SUMMIT = 3;
    const showPath = `/companies/${SUMMIT}/show`;
    const summit = buildCompany({
      id: SUMMIT,
      name: "Summit Ortho",
      sector: "orthopedics",
      city: "Denver",
      state_abbr: "CO",
      size: 50,
    });
    const people = ["Lena", "Tomas", "Ravi", "Omar"].map((first_name, index) =>
      buildContact({ id: 31 + index, company_id: SUMMIT, first_name }),
    );
    const deals = ["Summit Ortho pilot", "Hand surgery add-on"].map(
      (name, index) => buildDeal({ id: index + 1, company_id: SUMMIT, name }),
    );

    const renderSummit = (company: Partial<Company> = {}) =>
      renderPage(showPath, {
        data: {
          companies: [{ ...summit, ...company }],
          contacts: people,
          deals,
        },
        store: memoryStore({
          [CONFIGURATION_STORE_KEY]: {
            companySectors: [{ value: "orthopedics", label: "Orthopedics" }],
          },
        }),
      });

    const region = (name: string) =>
      document.querySelector<HTMLElement>(`[data-region="${name}"]`)!;
    const boxOf = (element: Element) => element.getBoundingClientRect();

    beforeEach(async () => {
      tables.contacts_summary = people;
      mockIsMobile.mockReturnValue(false);
      await page.viewport(1440, 1270);
    });

    it("renders the header with type, subtitle and actions", async () => {
      const screen = await renderSummit();
      await expect
        .poll(() => region("header")?.innerText)
        .toContain("Orthopedics in Denver, CO, 10 to 49 employees");
      const header = page.elementLocator(region("header"));

      const headings = screen.getByRole("heading", { level: 1 });
      expect(headings.elements()).toHaveLength(1);
      await expect.element(headings).toHaveTextContent("Summit Ortho");
      await expect
        .element(header.getByText("Provider", { exact: true }))
        .toBeVisible();
      const tile = boxOf(
        header.getByText("SO", { exact: true }).element().parentElement!,
      );
      expect([tile.width, tile.height]).toEqual([68, 68]);
      await expect
        .element(header.getByRole("link", { name: "Add contact" }))
        .toHaveAttribute("href", "/contacts/create");
      await expect
        .element(header.getByRole("link", { name: "New deal" }))
        .toHaveAttribute("href", "/deals/create");
      expect(region("header").outerHTML).not.toMatch(/#[0-9a-f]{3,8}\b/i);

      await openBillingLinks(screen);
    });

    it.each<[string, Partial<Company>, string]>([
      ["no sector", { sector: "" }, "Denver, CO, 10 to 49 employees"],
      [
        "no place",
        { city: "", state_abbr: "" },
        "Orthopedics, 10 to 49 employees",
      ],
      ["no size", { size: undefined }, "Orthopedics in Denver, CO"],
    ])(
      "leaves out of the subtitle what is missing: %s",
      async (_, company, subtitle) => {
        const screen = await renderSummit(company);

        await expect
          .element(screen.getByText(subtitle, { exact: true }))
          .toBeVisible();
      },
    );

    it("labels the five tabs with counts and opens each", async () => {
      tables.crm_files = [
        {
          ...buildFile({ id: 1, company_id: SUMMIT, name: "Pilot agreement" }),
        },
        { ...buildFile({ id: 2, company_id: GROUP }) },
      ];
      const Location = () => <output>{useLocation().pathname}</output>;
      const screen = await renderPage(showPath, {
        data: { companies: [summit], contacts: people, deals },
        layout: ({ children }) => (
          <>
            {children}
            <Location />
          </>
        ),
      });
      const tabs = () => [...region("tabs").querySelectorAll("button")];
      const currentTab = () =>
        tabs()
          .filter((tab) => tab.ariaCurrent === "true")
          .map(({ innerText }) => innerText);
      const openTab = async (name: string, path: string) => {
        await screen.getByRole("button", { name, exact: true }).click();
        await expect
          .element(screen.getByText(path, { exact: true }))
          .toBeInTheDocument();
        expect(currentTab()).toEqual([name]);
      };

      await expect
        .poll(() => region("tabs") && tabs().map(({ innerText }) => innerText))
        .toEqual(["Overview", "Contacts 4", "Deals 2", "Activity", "Files 1"]);
      expect(currentTab()).toEqual(["Overview"]);
      expect(region("header").nextElementSibling).toBe(region("tabs"));
      expect(region("details")).not.toBeNull();

      await openTab("Contacts 4", `${showPath}/contacts`);
      await expect
        .element(
          screen.getByRole("table", { name: "Contacts at Summit Ortho" }),
        )
        .toBeVisible();

      await openTab("Deals 2", `${showPath}/deals`);
      await expect
        .element(screen.getByRole("link", { name: /^Hand surgery add-on/ }))
        .toBeVisible();

      await openTab("Activity", `${showPath}/activity`);
      await expect
        .element(screen.getByText(/added the deal Hand surgery add-on$/))
        .toBeVisible();
      expect(region("details")).toBeNull();

      await openTab("Files 1", `${showPath}/files`);
      const files = screen.getByRole("table", {
        name: "Files for Summit Ortho",
      });
      await expect
        .element(files.getByRole("link", { name: "Pilot agreement" }))
        .toBeVisible();
      const folderCard = boxOf(region("drive-folder"));
      expect(boxOf(files.element()).left).toBe(boxOf(region("tabs")).left);
      expect(boxOf(files.element()).right).toBeLessThan(folderCard.left);
      expect(folderCard.right).toBe(boxOf(region("tabs")).right);

      await openTab("Overview", showPath);
      await expect.poll(() => region("details")).not.toBeNull();
    });

    it("stacks the header and tabs in one column on a phone without sideways scroll", async () => {
      mockIsMobile.mockReturnValue(true);
      await page.viewport(390, 844);

      const screen = await renderSummit();
      await expect
        .element(screen.getByRole("button", { name: "Contacts 4" }))
        .toBeVisible();

      const [title, actions] = [...region("header").children].map(boxOf);
      expect(actions.top).toBeGreaterThanOrEqual(title.bottom);
      expect(boxOf(region("tabs")).top).toBeGreaterThanOrEqual(
        boxOf(region("header")).bottom,
      );
      const tabTops = [...region("tabs").children].map((tab) => boxOf(tab).top);
      expect(new Set(tabTops).size).toBe(1);
      expect(screen.getByRole("heading", { level: 1 }).elements()).toHaveLength(
        1,
      );
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
    });

    it.each([320, 390, 768, 1280, 1920])(
      "keeps a long name and its actions inside the page at %i px",
      async (width) => {
        mockIsMobile.mockReturnValue(width < 768);
        await page.viewport(width, 900);

        await renderSummit({ name: "Unbroken".repeat(12) });
        await expect.poll(() => region("header")).not.toBeNull();

        const overflowing = [
          ...document.querySelectorAll(
            '[data-region="header"] *, [data-region="tabs"] *',
          ),
        ].filter((element) => boxOf(element).right > width);
        expect(overflowing).toEqual([]);
        expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
      },
    );

    it.each([
      { device: "desktop", isMobile: false, width: 1280 },
      { device: "mobile", isMobile: true, width: 390 },
    ])(
      "starts a contact and a deal for this company on $device",
      async ({ isMobile, width }) => {
        mockIsMobile.mockReturnValue(isMobile);
        await page.viewport(width, 844);
        const companyField = (screen: Screen) =>
          screen.getByRole("combobox", { name: /^(Practice|Company)/ });
        const contactScreen = await renderSummit();
        await contactScreen.getByText("Add contact").click();
        await expect
          .element(companyField(contactScreen))
          .toHaveTextContent("Summit Ortho");
        await contactScreen.unmount();

        const dealScreen = await renderSummit();
        await dealScreen.getByRole("link", { name: "New deal" }).click();

        await expect
          .element(companyField(dealScreen))
          .toHaveTextContent("Summit Ortho");
      },
    );
  });

  describe("contacts table", () => {
    const SUMMIT = 3;
    const QUERY_RETRIES_TIMEOUT_MS = 20000;
    const contactsPath = `/companies/${SUMMIT}/show/contacts`;
    const summit = buildCompany({ id: SUMMIT, name: "Summit Ortho" });
    const buildSummitContact = (
      id: number,
      name: [first: string, last: string],
      overrides: Partial<Contact>,
    ) =>
      buildContact({
        id,
        company_id: SUMMIT,
        first_name: name[0],
        last_name: name[1],
        ...overrides,
      });
    const reachable = (channel_status: ProspectChannelStatus) => ({
      channel_status,
      outreach_channel: null,
    });
    const people = [
      buildSummitContact(31, ["Summit Billing", "Office"], {
        title: "Shared inbox",
        status: "cold",
        last_seen: "2026-12-04T14:00:00+00:00",
        prospect: reachable("shared"),
      }),
      buildSummitContact(32, ["Ravi", "Menon"], {
        title: "Hand surgery",
        status: "warm",
        last_seen: "2026-12-09T14:00:00+00:00",
        prospect: reachable("shared"),
      }),
      buildSummitContact(33, ["Tomas", "Berg"], {
        title: "Practice administrator",
        status: "in-contract",
        last_seen: "2026-12-17T14:00:00+00:00",
        prospect: reachable("direct"),
      }),
      buildSummitContact(34, ["Lena", "Ortiz"], {
        title: "Orthopedic surgery",
        status: "hot",
        last_seen: "2026-12-30T14:40:00+00:00",
        prospect: reachable("direct"),
      }),
    ];

    const renderContacts = (
      contacts: Contact[],
      props: Parameters<typeof renderPage>[1] = {},
    ) => {
      tables.contacts_summary = contacts.map(
        ({ prospect: _prospect, ...contact }) => contact,
      );
      return renderPage(contactsPath, {
        data: { companies: [summit], contacts },
        ...props,
      });
    };

    const cellsOf = (table: Element | null) =>
      [...(table?.querySelectorAll("tbody tr") ?? [])].map((row) =>
        [...row.children].map((cell) => (cell as HTMLElement).innerText),
      );
    const findTable = () => document.querySelector('[data-region="contacts"]');

    beforeEach(async () => {
      mockIsMobile.mockReturnValue(false);
      await page.viewport(1440, 1270);
      vi.setSystemTime(new Date("2026-12-30T15:05:00.000Z"));
      return async () => {
        vi.useRealTimers();
        await i18nProvider.changeLocale("en");
      };
    });

    it("lists the people of Summit Ortho by last activity, with reach and status", async () => {
      const screen = await renderContacts(people);

      await expect
        .poll(() => cellsOf(findTable()))
        .toEqual([
          ["LO\nLena Ortiz\nOrthopedic surgery", "Direct", "Hot", "Today"],
          [
            "TB\nTomas Berg\nPractice administrator",
            "Direct",
            "In contract",
            "Dec 17",
          ],
          ["RM\nRavi Menon\nHand surgery", "Shared office", "Warm", "Dec 9"],
          [
            "SB\nSummit Billing Office\nShared inbox",
            "Shared office",
            "Cold",
            "Dec 4",
          ],
        ]);
      const table = screen.getByRole("table", {
        name: "Contacts at Summit Ortho",
      });
      expect(
        table
          .getByRole("columnheader")
          .elements()
          .map(({ textContent }) => textContent),
      ).toEqual(["Name", "Reach", "Status", "Last activity"]);
      expect(table.element().outerHTML).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    });

    it("keeps a missing date last when the activity sort is reversed", async () => {
      tables.contacts_summary = [
        people[0],
        { ...people[1], last_seen: null },
        people[2],
      ];
      const screen = await renderPage(contactsPath, {
        data: { companies: [summit], contacts: people },
      });
      const activityDates = () =>
        cellsOf(findTable()).map(([, , , lastActivity]) => lastActivity);
      await expect.poll(activityDates).toEqual(["Dec 17", "Dec 4", ""]);

      await screen.getByRole("button", { name: /Sort by/ }).click();
      await screen.getByRole("menuitem", { name: /Last seen/ }).click();

      await expect.poll(activityDates).toEqual(["Dec 4", "Dec 17", ""]);
    });

    it("tells people who must not be contacted from people without a channel", async () => {
      await renderContacts([
        { ...people[3], prospect: reachable("blocked") },
        { ...people[2], prospect: reachable("none") },
      ]);

      await expect
        .poll(() => cellsOf(findTable()).map(([, reach]) => reach))
        .toEqual(["Do not contact", "No channel"]);
    });

    it("speaks French", async () => {
      await i18nProvider.changeLocale("fr");
      await renderContacts(
        [people[3], { ...people[1], prospect: reachable("blocked") }],
        { i18nProvider },
      );

      await expect
        .poll(() => cellsOf(findTable()))
        .toEqual([
          [
            "LO\nLena Ortiz\nOrthopedic surgery",
            "Direct",
            "Hot",
            "Aujourd'hui",
          ],
          [
            "RM\nRavi Menon\nHand surgery",
            "Ne pas contacter",
            "Warm",
            "9 déc.",
          ],
        ]);
    });

    it(
      "shows no reach rather than a guess when it fails to load, and recovers with Retry",
      { timeout: 30000 },
      async () => {
        let isFailing = true;
        const provider = createDataProvider({
          db: createCrmDb({ companies: [summit], contacts: people }),
          silent: true,
        });
        const screen = await renderContacts(people, {
          dataProvider: {
            getList: async (resource, params) => {
              if (isFailing && params.meta?.prospect) throw new Error("raw");
              return provider.getList(resource, params);
            },
          },
        });
        await expect
          .element(
            screen
              .getByRole("alert")
              .filter({ hasText: "Reach could not be loaded." }),
            { timeout: QUERY_RETRIES_TIMEOUT_MS },
          )
          .toBeVisible();
        expect(cellsOf(findTable()).map(([, reach]) => reach)).toEqual([
          "",
          "",
          "",
          "",
        ]);

        isFailing = false;
        await screen.getByRole("button", { name: "Retry" }).click();

        await expect
          .poll(() => cellsOf(findTable()).map(([, reach]) => reach))
          .toEqual(["Direct", "Direct", "Shared office", "Shared office"]);
        await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
      },
    );

    it("shows the first five contacts and leads to the others", async () => {
      const contacts = Array.from({ length: 6 }, (_, index) =>
        buildSummitContact(41 + index, ["Person", `${index + 1}`], {
          last_seen: `2026-12-${20 - index}T14:00:00+00:00`,
          prospect: reachable("direct"),
        }),
      );
      tables.contacts_summary = contacts;
      const screen = await renderPage("/", {
        data: { companies: [summit], contacts },
        children: (
          <CompanyRoster companyId={SUMMIT}>
            <CompanyContactsTable
              companyName="Summit Ortho"
              limit={5}
              viewAllTo={contactsPath}
            />
          </CompanyRoster>
        ),
      });
      await expect.poll(() => cellsOf(findTable())).toHaveLength(5);
      await expect
        .element(screen.getByRole("link", { name: /Person 6/ }))
        .not.toBeInTheDocument();

      await screen.getByRole("link", { name: "View all contacts (6)" }).click();

      await expect.poll(() => cellsOf(findTable())).toHaveLength(6);
      await expect
        .element(screen.getByRole("link", { name: /View all contacts/ }))
        .not.toBeInTheDocument();
    });

    it("lists the contacts of the demo, which has no outreach data", async () => {
      config.isDemo = true;
      const { prospect: _prospect, ...demoContact } = people[3];

      await renderContacts([
        demoContact,
        { ...demoContact, id: 35, last_seen: "", email_jsonb: [] },
      ]);

      await expect
        .poll(() => cellsOf(findTable()).map(([, reach]) => reach))
        .toEqual(["Direct", "No channel"]);
    });

    it.each([768, 1024, 1280, 1440, 1920])(
      "keeps long values inside their cells at %i px",
      async (width) => {
        await page.viewport(width, 900);
        const long = "Unbroken".repeat(12);
        await renderContacts([
          { ...people[2], prospect: reachable("blocked") },
          { ...people[0], first_name: long, last_name: long, title: long },
        ]);
        await expect.poll(() => cellsOf(findTable())).toHaveLength(2);
        await expect
          .poll(() => cellsOf(findTable())[0][1])
          .toBe("Do not contact");

        const overflowing = [
          ...findTable()!.querySelectorAll("tbody :is(th, td)"),
        ].filter((cell) => {
          const { right } = cell.getBoundingClientRect();
          return [...cell.querySelectorAll("*")].some(
            (child) => child.getBoundingClientRect().right > right,
          );
        });

        expect(overflowing).toEqual([]);
        expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
      },
    );
  });

  describe.each([
    { device: "desktop", isMobile: false, width: 1280, height: 800 },
    { device: "mobile", isMobile: true, width: 390, height: 844 },
  ])("billing links dialog on $device", ({ isMobile, width, height }) => {
    const LinksDialog = () => {
      const [isOpen, setIsOpen] = useState(false);
      return (
        <>
          <button onClick={() => setIsOpen(true)}>Open links</button>
          <AccountLinksDialog
            companyId={GROUP}
            open={isOpen}
            onOpenChange={setIsOpen}
          />
        </>
      );
    };

    const openDialog = async () => {
      const screen = await renderPage("/", { children: <LinksDialog /> });
      await screen.getByRole("button", { name: "Open links" }).click();
      await expect.element(linksDialog(screen)).toBeVisible();
      return screen;
    };

    beforeEach(async () => {
      mockIsMobile.mockReturnValue(isMobile);
      await page.viewport(width, height);
    });

    it("reads the links only once it opens", async () => {
      const requests = vi.fn(fakePostgrest);
      vi.stubGlobal("fetch", requests);
      const screen = await renderPage("/", { children: <LinksDialog /> });
      const open = screen.getByRole("button", { name: "Open links" });
      await expect.element(open).toBeVisible();
      expect(requests).not.toHaveBeenCalled();

      await open.click();

      await expect
        .element(screen.getByText("No client practice is linked yet."))
        .toBeVisible();
    });

    it("links and unlinks a billing firm", async () => {
      const screen = await openDialog();

      await linkFirm(screen);
      expect(tables.rcm_practice_links).toEqual([
        { rcm_company_id: FIRM, practice_company_id: GROUP },
      ]);
      await unlinkFirm(screen);

      expect(tables.rcm_practice_links).toEqual([]);
      await expect
        .element(
          linksDialog(screen).getByRole("heading", {
            name: "Billing relationships",
          }),
        )
        .toHaveFocus();
    });

    it("closes when a linked company opens", async () => {
      tables.rcm_practice_links = [
        { rcm_company_id: FIRM, practice_company_id: GROUP },
      ];
      const screen = await openDialog();

      await billingFirms(screen).getByRole("link").click();

      await expect
        .element(screen.getByRole("heading", { name: "Test Firm" }))
        .toBeVisible();
      await expect.element(linksDialog(screen)).not.toBeInTheDocument();
    });
  });

  it("counts the roster members in the contacts tab", async () => {
    mockIsMobile.mockReturnValue(false);

    const screen = await renderPage(`/companies/${GROUP}/show`);

    await expect
      .element(screen.getByRole("button", { name: "Contacts 2" }))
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
