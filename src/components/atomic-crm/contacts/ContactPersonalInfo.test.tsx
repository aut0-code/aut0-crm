import { render } from "vitest-browser-react";
import { page as browserPage, userEvent } from "vitest/browser";

import { createDataProvider } from "@/components/atomic-crm/providers/fakerest";
import {
  buildCompany,
  buildContact,
  createCrmDb,
  StoryWrapper,
} from "@/test/StoryWrapper";
import { getProspectOne } from "../providers/supabase/prospect-list";
import type { Contact } from "../types";
import { ContactShow } from "./ContactShow";

const { mockIsMobile, readView, getSession } = vi.hoisted(() => {
  window._atomicCrmConfig = {
    supabaseUrl: "http://crm.invalid",
    supabasePublishableKey: "test-key",
  };
  return {
    mockIsMobile: vi.fn(),
    readView: vi.fn<(view: string, columns: string | null) => Response>(),
    getSession: vi.fn(),
  };
});
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: mockIsMobile }));
vi.mock("../providers/supabase/supabase", async () => {
  const { createClient } = await import("@supabase/supabase-js");
  const client = createClient("http://crm.invalid", "test-key", {
    auth: { persistSession: false },
    global: {
      fetch: async (input) => {
        const { pathname, searchParams } = new URL(String(input));
        return readView(pathname.split("/").pop()!, searchParams.get("select"));
      },
    },
  });
  client.auth.getSession = getSession;
  return { getSupabaseClient: () => client };
});

const EMAIL = "avery@example.invalid";
const PHONE = "+1 555 010 0100";
const OFFICE = "office@example.invalid";
const HARBOR = 10;
const MAIN_LINE = "(555) 010-0140";
const UNRESOLVED =
  "Unresolved shared address: a reply cannot be matched to one person.";
const READS_BEFORE_ERROR = 4;

const VIEWPORTS = [
  { surface: "desktop aside", width: 1280, height: 800 },
  { surface: "mobile details", width: 390, height: 844 },
];

const directChannels = [
  { scope: "direct", company_id: null, kind: "email", value: EMAIL },
  { scope: "direct", company_id: null, kind: "phone", value: PHONE },
].map((channel) => ({
  ...channel,
  contact_id: 1,
  is_eligible: true,
  denial: null as string | null,
}));

const officeChannel = {
  ...directChannels[0],
  scope: "shared",
  company_id: HARBOR,
  value: OFFICE,
};
const mainLine = { ...officeChannel, kind: "phone", value: MAIN_LINE };

const serveViews = (views: Record<string, object[]> = {}) => {
  const rows: Record<string, object[]> = {
    contact_outreach_eligibility: directChannels,
    contact_restrictions: [],
    email_reply_matches: [
      { email: EMAIL, contact_id: 1 },
      { email: OFFICE, contact_id: null },
    ],
    ...views,
  };
  readView.mockImplementation((view) => Response.json(rows[view] ?? []));
};

const signIn = (app_metadata: object) =>
  getSession.mockResolvedValue({
    data: { session: { user: { app_metadata } } },
    error: null,
  });

const renderContact = async (
  { width, height }: { width: number; height: number },
  overrides: Partial<Contact> = {},
) => {
  await browserPage.viewport(width, height);
  mockIsMobile.mockReturnValue(width < 768);
  const contact = buildContact({
    id: 1,
    first_name: "Avery",
    last_name: "Test",
    company_id: HARBOR,
    email_jsonb: [{ email: EMAIL, type: "Work" }],
    phone_jsonb: [{ number: PHONE, type: "Work" }],
    ...overrides,
  });
  const crm = createDataProvider({
    db: createCrmDb({
      contacts: [contact],
      companies: [
        buildCompany({
          id: HARBOR,
          name: "Harbor",
          phone_number: MAIN_LINE,
        }),
      ],
    }),
    silent: true,
  });
  const screen = await render(
    <StoryWrapper
      dataProvider={{
        ...crm,
        getOne: (resource, params) =>
          resource === "contacts"
            ? getProspectOne((rest) => crm.getOne(resource, rest), params)
            : crm.getOne(resource, params),
      }}
      initialEntries={["/?tab=details"]}
    >
      <ContactShow resource="contacts" id={1} />
    </StoryWrapper>,
  );
  const outreachHrefs = () => {
    const links = screen.container.querySelectorAll(
      'a[href^="mailto:"], a[href^="tel:"]',
    );
    // The desktop header links the phone number a second time.
    return [
      ...new Set(Array.from(links, (link) => link.getAttribute("href"))),
    ].sort();
  };
  return { screen, outreachHrefs };
};

describe.each(VIEWPORTS)("ContactPersonalInfo in the $surface", (viewport) => {
  beforeEach(() => {
    serveViews();
    signIn({});
    return () => vi.restoreAllMocks();
  });

  it("links the addresses of a reachable provider for a teammate", async () => {
    const { screen, outreachHrefs } = await renderContact(viewport);

    await expect
      .poll(outreachHrefs)
      .toEqual([`mailto:${EMAIL}`, "tel:+15550100100"]);
    expect(screen.getByText(/do not contact/i).query()).toBeNull();
  });

  it("names the suppression reason and shows plain addresses", async () => {
    serveViews({
      contact_restrictions: [{ contact_id: 1, reason_code: "requested" }],
      contact_outreach_eligibility: directChannels.map((channel) => ({
        ...channel,
        is_eligible: false,
        denial: "contact_restricted",
      })),
    });

    const { screen, outreachHrefs } = await renderContact(viewport);

    await expect
      .element(screen.getByText(/this person asked not to be contacted/).last())
      .toBeVisible();
    await expect.element(screen.getByText(EMAIL)).toBeVisible();
    await expect.element(screen.getByText(PHONE)).toBeVisible();
    expect(outreachHrefs()).toEqual([]);
  });

  it("shows a practice inbox as unresolved plain text", async () => {
    serveViews({ contact_outreach_eligibility: [officeChannel] });

    const { screen, outreachHrefs } = await renderContact(viewport, {
      email_jsonb: [],
      phone_jsonb: [],
    });

    await expect.element(screen.getByText(OFFICE)).toBeVisible();
    await expect.element(screen.getByText(UNRESOLVED)).toBeVisible();
    expect(outreachHrefs()).toEqual([]);
    expect(screen.getByRole("button", { name: "Copy" }).query()).toBeNull();
  });

  it("lists a practice inbox once when the record also has it", async () => {
    serveViews({
      contact_outreach_eligibility: [
        { ...officeChannel, scope: "direct", company_id: null },
        officeChannel,
      ],
    });

    const { screen, outreachHrefs } = await renderContact(viewport, {
      email_jsonb: [{ email: "Office@example.invalid", type: "Work" }],
      phone_jsonb: [],
    });

    await expect
      .element(screen.getByText(/unresolved shared address/i))
      .toBeVisible();
    expect(
      screen.getByText(/^office@example\.invalid$/i).elements(),
    ).toHaveLength(1);
    expect(outreachHrefs()).toEqual([]);
  });

  it("withholds only the address that also reaches a restricted person", async () => {
    serveViews({
      contact_outreach_eligibility: directChannels.map((channel) =>
        channel.kind === "phone"
          ? { ...channel, is_eligible: false, denial: "channel_restricted" }
          : channel,
      ),
    });

    const { screen, outreachHrefs } = await renderContact(viewport);

    await expect
      .element(screen.getByText(/also reaches someone who must not/))
      .toBeVisible();
    await expect.poll(outreachHrefs).toEqual([`mailto:${EMAIL}`]);
  });

  it("offers no outreach to an agent session", async () => {
    signIn({ actor_type: "agent", crm_role: "agent" });

    const { screen, outreachHrefs } = await renderContact(viewport);

    await expect
      .element(screen.getByText(/agent sessions cannot contact people/i))
      .toBeVisible();
    await expect.element(screen.getByText(EMAIL)).toBeVisible();
    expect(outreachHrefs()).toEqual([]);
  });

  it("labels a saved direct channel apart from the shared one", async () => {
    const phone = "+1 555 010 0177";
    serveViews({
      contact_outreach_eligibility: [
        { ...directChannels[1], value: phone },
        officeChannel,
      ],
    });

    const { screen, outreachHrefs } = await renderContact(viewport, {
      email_jsonb: [],
      phone_jsonb: [],
    });

    await expect
      .element(screen.getByRole("group", { name: phone }))
      .toHaveTextContent(`${phone}Direct`);
    await expect
      .element(screen.getByRole("group", { name: OFFICE }))
      .toMatchTextContent(`${OFFICE}Shared office`);
    await expect.poll(outreachHrefs).toEqual(["tel:+15550100177"]);
  });

  it("says when no address is on file", async () => {
    serveViews({ contact_outreach_eligibility: [] });

    const { screen } = await renderContact(viewport, {
      email_jsonb: [],
      phone_jsonb: [],
    });

    await expect
      .element(screen.getByText("No email or phone number on file."))
      .toBeVisible();
  });

  it("withholds the links when the check fails, until a retry succeeds", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    readView.mockImplementation((view) =>
      view === "email_reply_matches"
        ? Response.json({ message: "synthetic failure" }, { status: 400 })
        : Response.json(
            view === "contact_outreach_eligibility" ? directChannels : [],
          ),
    );
    const { screen, outreachHrefs } = await renderContact(viewport);
    const retry = screen.getByRole("button", { name: "Retry" });
    await expect.element(retry, { timeout: 12000 }).toBeVisible();
    await expect.element(screen.getByText(EMAIL)).toBeVisible();
    expect(outreachHrefs()).toEqual([]);

    serveViews();
    await retry.click();

    await expect
      .poll(outreachHrefs)
      .toEqual([`mailto:${EMAIL}`, "tel:+15550100100"]);
    await expect.element(retry).not.toBeInTheDocument();
  }, 20000);

  // Both checks read contact_restrictions, each with its own column.
  it.each([
    { failing: "both checks", failingColumns: ["contact_id", "reason_code"] },
    { failing: "only the prospect check", failingColumns: ["contact_id"] },
  ])(
    "restores the links on retry after $failing ran out of attempts",
    async ({ failingColumns }) => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const serve = readView.getMockImplementation()!;
      let failedReads = 0;
      readView.mockImplementation((view, columns) => {
        if (
          view !== "contact_restrictions" ||
          !failingColumns.includes(columns!)
        ) {
          return serve(view, columns);
        }
        failedReads += 1;
        return Response.json({ message: "synthetic failure" }, { status: 400 });
      });
      const { screen, outreachHrefs } = await renderContact(viewport);
      await expect
        .poll(() => failedReads, { timeout: 12000 })
        .toBe(READS_BEFORE_ERROR * failingColumns.length);
      const retry = screen.getByRole("button", { name: "Retry" });
      await expect.element(retry).toBeVisible();
      expect(outreachHrefs()).toEqual([]);

      serveViews();
      await retry.click();

      await expect
        .poll(outreachHrefs)
        .toEqual([`mailto:${EMAIL}`, "tel:+15550100100"]);
      await expect.element(retry).not.toBeInTheDocument();
    },
    20000,
  );
});

it("says on a phone whether the contact can be contacted", async () => {
  serveViews();
  signIn({});
  const { screen } = await renderContact(VIEWPORTS[1]);

  await expect
    .element(screen.getByText("Contactable", { exact: true }))
    .toBeVisible();
});

describe("Reach", () => {
  const desktop = VIEWPORTS[0];
  const reach = () => document.querySelector('[data-region="reach"]')!;

  beforeEach(() => {
    serveViews();
    signIn({});
    return () => vi.restoreAllMocks();
  });

  it("copies an allowed email from Reach", async () => {
    const writeText = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockResolvedValue();
    const { screen } = await renderContact(desktop);

    await screen.getByRole("button", { name: "Copy" }).click();

    expect(writeText).toHaveBeenCalledWith(EMAIL);
  });

  it("lists emails, phones, then the shared channels, with who each reaches", async () => {
    serveViews({
      contact_outreach_eligibility: [officeChannel, ...directChannels],
    });
    const { screen } = await renderContact(desktop);

    await expect.element(screen.getByText(OFFICE)).toBeVisible();

    const rows = Array.from(
      reach().querySelectorAll('[role="group"]'),
      (row) => row.textContent,
    );
    expect(rows).toEqual([
      `${EMAIL}DirectWork`,
      `${PHONE}DirectWork`,
      `${OFFICE}Shared officeRead by several people`,
    ]);
  });

  it.each([
    { contact: "without another channel", channels: [] },
    { contact: "with only a phone number", channels: [directChannels[1]] },
    {
      contact: "whose own email is restricted",
      channels: [
        {
          ...directChannels[0],
          is_eligible: false,
          denial: "channel_restricted",
        },
      ],
    },
  ])(
    "says why a shared inbox has no link for a contact $contact",
    async ({ channels }) => {
      serveViews({
        contact_outreach_eligibility: [...channels, officeChannel],
      });
      const { screen } = await renderContact(desktop, {
        email_jsonb: [],
        phone_jsonb: [],
      });

      await expect
        .element(screen.getByRole("group", { name: OFFICE }))
        .toHaveTextContent(
          `${OFFICE}Shared officeRead by several people${UNRESOLVED}`,
        );
    },
  );

  it("offers the practice's main line behind the contact's own number", async () => {
    const otherLine = { ...mainLine, value: "(555) 010-0141" };
    serveViews({
      contact_outreach_eligibility: [...directChannels, mainLine, otherLine],
    });
    const { screen, outreachHrefs } = await renderContact(desktop);
    const line = screen.getByRole("group", { name: MAIN_LINE });
    const toggle = screen.getByRole("button", { name: "Practice main line" });

    await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
    await expect
      .element(screen.getByRole("group", { name: otherLine.value }))
      .toMatchTextContent("Shared officeRead by several people");
    await expect.element(line).not.toBeInTheDocument();
    expect(outreachHrefs()).toEqual([
      `mailto:${EMAIL}`,
      "tel:+15550100100",
      "tel:5550100140",
      "tel:5550100141",
    ]);

    (toggle.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");

    await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
    await expect
      .element(line.getByRole("link", { name: MAIN_LINE }))
      .toBeVisible();
    await userEvent.keyboard("{Tab}{Tab}");
    expect(document.activeElement?.getAttribute("href")).toBe("tel:5550100140");
  });

  it("shows the main line as plain text to an agent session", async () => {
    signIn({ actor_type: "agent", crm_role: "agent" });
    serveViews({ contact_outreach_eligibility: [...directChannels, mainLine] });
    const { screen, outreachHrefs } = await renderContact(desktop);

    await screen.getByRole("button", { name: "Practice main line" }).click();

    await expect.element(screen.getByText(MAIN_LINE)).toBeVisible();
    expect(outreachHrefs()).toEqual([]);
  });

  it("links the practice's main line for a contact without a number", async () => {
    serveViews({ contact_outreach_eligibility: [directChannels[0], mainLine] });
    const { outreachHrefs } = await renderContact(desktop, { phone_jsonb: [] });

    await expect
      .poll(outreachHrefs)
      .toEqual([`mailto:${EMAIL}`, "tel:5550100140"]);
  });

  it.each([
    { restricted: PHONE, hrefs: [`mailto:${EMAIL}`, "tel:5550100140"] },
    { restricted: MAIN_LINE, hrefs: [`mailto:${EMAIL}`, "tel:+15550100100"] },
  ])(
    "keeps the practice's main line when $restricted is restricted",
    async ({ restricted, hrefs }) => {
      serveViews({
        contact_outreach_eligibility: [...directChannels, mainLine].map(
          (channel) =>
            channel.value === restricted
              ? { ...channel, is_eligible: false, denial: "channel_restricted" }
              : channel,
        ),
      });
      const { screen, outreachHrefs } = await renderContact(desktop);

      await expect.poll(outreachHrefs).toEqual(hrefs);
      await expect
        .element(screen.getByRole("group", { name: MAIN_LINE }))
        .toBeVisible();
    },
  );

  it("names every restriction of a shared address that is also restricted", async () => {
    serveViews({
      contact_outreach_eligibility: [
        { ...officeChannel, is_eligible: false, denial: "channel_restricted" },
      ],
    });
    const { screen, outreachHrefs } = await renderContact(desktop, {
      email_jsonb: [],
      phone_jsonb: [],
    });

    const office = screen.getByRole("group", { name: OFFICE });
    await expect.element(office).toMatchTextContent(/also reaches someone/);
    await expect
      .element(office)
      .toMatchTextContent(/Unresolved shared address/);
    expect(outreachHrefs()).toEqual([]);
  });

  it("links the LinkedIn profile", async () => {
    const profile = "https://www.linkedin.com/in/avery-test";
    const { screen } = await renderContact(desktop, { linkedin_url: profile });

    await expect
      .element(screen.getByRole("link", { name: "LinkedIn" }))
      .toHaveAttribute("href", profile);
  });
});
