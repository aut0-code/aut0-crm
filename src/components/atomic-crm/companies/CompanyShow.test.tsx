import { useState } from "react";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import {
  buildCompany,
  buildContact,
  buildDealWithRequiredFieldsOnly,
  StoryWrapper,
} from "@/test/StoryWrapper";
import { config } from "../root/config";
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

  const openLinkedAccount = (screen: Screen, name: string) =>
    screen.getByRole("region").getByRole("link", { name }).click();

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

    // A company opened for the first time starts on the desktop Activity tab.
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
