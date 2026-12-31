import { useDataProvider, type DataProvider } from "ra-core";
import { useQueryClient } from "@tanstack/react-query";
import { useLocation } from "react-router";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";
import { createDataProvider } from "@/components/atomic-crm/providers/fakerest";
import {
  buildCompany,
  buildContact,
  buildSale,
  createCrmDb,
  StoryWrapper,
} from "@/test/StoryWrapper";
import { Topbar } from "../layout/Topbar";
import { NoteCreateSheet } from "../notes/NoteCreateSheet";
import { updateTask } from "../providers/supabase/provider-profile";
import { config } from "../root/config";
import { TaskCreateSheet } from "../tasks/TaskCreateSheet";
import type { Task } from "../types";
import { ContactEditSheet } from "./ContactEditSheet";
import { ContactShow } from "./ContactShow";
import { MobileSuccess } from "./ContactShow.mobile.stories";

const { mockIsMobile, serve } = vi.hoisted(() => ({
  mockIsMobile: vi.fn(() => true),
  serve: vi.fn<(path: string, body: string) => Response>(),
}));
vi.mock("@/hooks/use-mobile", () => ({
  useIsMobile: mockIsMobile,
}));
vi.mock("../providers/supabase/supabase", async () => {
  const { createClient } = await import("@supabase/supabase-js");
  const client = createClient("http://crm.invalid", "test-key", {
    auth: { persistSession: false },
    global: {
      fetch: async (input, init) =>
        serve(
          new URL(String(input)).pathname.replace("/rest/v1/", ""),
          String(init?.body ?? ""),
        ),
    },
  });
  return { getSupabaseClient: () => client };
});

describe("ContactShow", () => {
  beforeEach(() => {
    mockIsMobile.mockReturnValue(true);
  });

  it("renders a safe zero-task label before nb_tasks is available", async () => {
    const screen = await render(<MobileSuccess />);

    await expect
      .element(screen.getByRole("tab", { name: "0 tasks" }))
      .toBeVisible();
    await expect
      .poll(
        () => screen.container.textContent?.includes("%{smart_count}") ?? false,
      )
      .toBe(false);
    await expect
      .poll(() => screen.container.textContent?.includes("||||") ?? false)
      .toBe(false);
  });

  it("offers search but no refresh in the header of a contact page", async () => {
    const screen = await render(<MobileSuccess />);

    await expect
      .element(screen.getByRole("button", { name: "Search", exact: true }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Refresh" }))
      .not.toBeInTheDocument();
  });

  it("opens on the tab named in the URL, as global search links to tasks", async () => {
    const screen = await render(
      <StoryWrapper
        data={{ contacts: [buildContact({ id: 1 })] }}
        initialEntries={["/?tab=tasks"]}
      >
        <ContactShow resource="contacts" id={1} />
      </StoryWrapper>,
    );

    await expect
      .element(screen.getByRole("tab", { name: "0 tasks" }))
      .toHaveAttribute("aria-selected", "true");
  });

  it("shows the contact tasks tab after creating a task for the contact", async () => {
    const screen = await render(
      <StoryWrapper data={{ contacts: [buildContact({ id: 1 })] }}>
        <TaskCreateSheet open onOpenChange={() => {}} contact_id={1} />
      </StoryWrapper>,
    );

    await screen.getByLabelText(/description/i).fill("Call back");
    await screen.getByRole("button", { name: /^save$/i }).click();

    await expect
      .element(screen.getByRole("tab", { name: "1 task" }))
      .toHaveAttribute("aria-selected", "true");
    await expect.element(screen.getByText("Call back")).toBeVisible();
  });

  it("saves a contact edit right away, without a success snackbar", async () => {
    let dataProvider: DataProvider | null = null;
    const DataProviderListener = () => {
      dataProvider = useDataProvider();
      return null;
    };

    const screen = await render(
      <StoryWrapper
        data={{ contacts: [buildContact({ id: 1, first_name: "Ada" })] }}
      >
        <DataProviderListener />
        <ContactEditSheet open onOpenChange={() => {}} contactId={1} />
      </StoryWrapper>,
    );

    // The form renders before the record loads, then resets to it: typing
    // earlier gets overwritten.
    await expect
      .element(screen.getByLabelText(/first name/i))
      .toHaveValue("Ada");
    await screen.getByLabelText(/first name/i).fill("Grace");
    await screen.getByRole("button", { name: /^save$/i }).click();

    await expect
      .poll(async () => {
        const { data } = await dataProvider!.getOne("contacts", { id: 1 });
        return data.first_name;
      })
      .toBe("Grace");
    expect(screen.getByText("Element updated").query()).toBeNull();
    expect(screen.getByRole("button", { name: /undo/i }).query()).toBeNull();
  });

  it("shows the new note after creating it", async () => {
    const screen = await render(
      <StoryWrapper
        data={{
          contacts: [
            buildContact({ id: 1, first_name: "Ada", last_name: "Lovelace" }),
          ],
        }}
      >
        <NoteCreateSheet open onOpenChange={() => {}} contact_id={1} />
      </StoryWrapper>,
    );

    await screen.getByRole("textbox").first().fill("Met at the fair");
    await screen.getByRole("button", { name: /^save$/i }).click();

    await expect
      .element(screen.getByRole("heading", { name: "Note for Ada Lovelace" }))
      .toBeVisible();
    await expect.element(screen.getByText("Met at the fair")).toBeVisible();
    expect(screen.getByRole("tab", { name: "Notes" }).query()).toBeNull();
  });

  it("stays on the note after editing it", async () => {
    const screen = await render(
      <StoryWrapper
        data={{
          contacts: [
            buildContact({ id: 1, first_name: "Ada", last_name: "Lovelace" }),
          ],
          contact_notes: [
            {
              id: 1,
              contact_id: 1,
              text: "Met at the fair",
              date: "2025-01-01T10:00:00.000Z",
              sales_id: 0,
              status: "warm",
              attachments: [],
            },
          ],
        }}
        initialEntries={["/contacts/1/notes/1"]}
      >
        {null}
      </StoryWrapper>,
    );

    await screen.getByRole("button", { name: "Edit note" }).click();
    await screen.getByRole("textbox").first().fill("Met at the conference");
    await screen.getByRole("button", { name: /^save$/i }).click();

    await expect
      .element(screen.getByText("Met at the conference"))
      .toBeVisible();
    await expect
      .element(screen.getByRole("heading", { name: "Note for Ada Lovelace" }))
      .toBeVisible();
    expect(screen.getByRole("tab", { name: "Notes" }).query()).toBeNull();
  });

  it("links phone numbers to the dialer, keeping the extension as a pause", async () => {
    const screen = await render(
      <StoryWrapper
        data={{
          contacts: [
            buildContact({
              id: 1,
              phone_jsonb: [{ number: "(263) 963-6427 x6649", type: "Work" }],
            }),
          ],
        }}
        initialEntries={["/?tab=details"]}
      >
        <ContactShow resource="contacts" id={1} />
      </StoryWrapper>,
    );

    await expect
      .element(screen.getByRole("link", { name: "(263) 963-6427 x6649" }))
      .toHaveAttribute("href", "tel:2639636427,6649");
  });

  describe.each([
    { layout: "mobile", isMobile: true, blockedLabel: "Blocked" },
    { layout: "desktop", isMobile: false, blockedLabel: "Not contactable" },
  ])("outreach on $layout", ({ isMobile, blockedLabel }) => {
    const renderContact = (channel_status: "blocked" | "direct") => {
      mockIsMobile.mockReturnValue(isMobile);
      return render(
        <StoryWrapper
          data={{ contacts: [buildReachableContact(channel_status)] }}
          initialEntries={["/?tab=details"]}
        >
          <ContactShow resource="contacts" id={1} />
        </StoryWrapper>,
      );
    };

    it("shows a blocked contact's details without a way to reach out", async () => {
      const screen = await renderContact("blocked");

      await expect.element(screen.getByText(blockedLabel)).toBeVisible();
      await expect.element(screen.getByText("ada@example.com")).toBeVisible();
      await expect.element(screen.getByText("(263) 963-6427")).toBeVisible();
      expect(getOutreachHrefs(screen.container)).toEqual([]);
      expect(screen.getByRole("button", { name: "Copy" }).query()).toBeNull();
    });

    it("links a reachable contact's email and phone", async () => {
      const screen = await renderContact("direct");

      await expect
        .poll(() => getOutreachHrefs(screen.container))
        .toEqual(["mailto:ada@example.com", "tel:2639636427"]);
    });
  });

  it("offers no outreach when the restriction check fails", async () => {
    const contact = buildReachableContact("direct");
    const baseDataProvider = createDataProvider({
      db: createCrmDb({ contacts: [contact] }),
      silent: true,
    });
    const screen = await render(
      <StoryWrapper
        data={{ contacts: [contact] }}
        dataProvider={{
          getOne: (resource, params) =>
            params.meta?.prospect
              ? Promise.reject(new Error("Failed to load prospects"))
              : baseDataProvider.getOne(resource, params),
        }}
        initialEntries={["/?tab=details"]}
      >
        <ContactShow resource="contacts" id={1} />
      </StoryWrapper>,
    );

    await expect.element(screen.getByText("ada@example.com")).toBeVisible();
    expect(getOutreachHrefs(screen.container)).toEqual([]);
  });

  it("offers no outreach beside the edit form of a blocked contact", async () => {
    mockIsMobile.mockReturnValue(false);
    const screen = await render(
      <StoryWrapper
        data={{ contacts: [buildReachableContact("blocked")] }}
        initialEntries={["/contacts/1"]}
      >
        {null}
      </StoryWrapper>,
    );

    await expect
      .element(screen.getByPlaceholder("Email"))
      .toHaveValue("ada@example.com");
    expect(getOutreachHrefs(screen.container)).toEqual([]);
  });

  it("shows an error when the contact cannot be loaded", async () => {
    const screen = await render(
      <StoryWrapper data={{ contacts: [] }}>
        {/* An id no other test loads, so no persisted query cache can serve it */}
        <ContactShow resource="contacts" id={404} />
      </StoryWrapper>,
    );

    await expect
      .element(screen.getByText("Error loading contact"))
      .toBeVisible();
  });

  it("keeps showing a loaded contact when refreshing it fails", async () => {
    const contact = buildContact({ id: 405 });
    const baseDataProvider = createDataProvider({
      db: createCrmDb({ contacts: [contact] }),
      silent: true,
    });
    let isOffline = false;
    let refetchQueries: (() => Promise<void>) | null = null;

    const QueryClientListener = () => {
      const queryClient = useQueryClient();
      refetchQueries = () => queryClient.refetchQueries();
      return null;
    };

    const screen = await render(
      <StoryWrapper
        data={{ contacts: [contact] }}
        dataProvider={{
          getOne: (resource, params) =>
            isOffline && resource === "contacts"
              ? Promise.reject(new Error("Failed to fetch"))
              : baseDataProvider.getOne(resource, params),
        }}
      >
        <QueryClientListener />
        <ContactShow resource="contacts" id={contact.id} />
      </StoryWrapper>,
    );
    await expect
      .element(screen.getByRole("tab", { name: "0 tasks" }))
      .toBeVisible();

    isOffline = true;
    await refetchQueries!();

    await expect
      .element(screen.getByText("Error loading contact"))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("tab", { name: "0 tasks" }))
      .toBeVisible();
  });
});

describe("contact header", () => {
  beforeEach(async () => {
    mockIsMobile.mockReturnValue(false);
    await page.viewport(1280, 800);
    return () => vi.restoreAllMocks();
  });

  const renderRecord = async () => {
    let dataProvider: DataProvider | null = null;
    const DataProviderListener = () => {
      dataProvider = useDataProvider();
      return null;
    };
    const screen = await render(
      <StoryWrapper
        data={{
          contacts: [buildContact({ id: 1, company_id: 1, status: "hot" })],
          companies: [buildCompany({ id: 1, name: "Harbor" })],
        }}
        initialEntries={["/contacts/1/show"]}
        layout={({ children }) => (
          <>
            <DataProviderListener />
            <LocationDisplay />
            {children}
          </>
        )}
      >
        {null}
      </StoryWrapper>,
    );
    await expect
      .element(screen.getByRole("button", { name: "Add follow-up" }).first())
      .toBeVisible();
    return { screen, dataProvider: dataProvider! };
  };

  const chooseAction = async (name: string) => {
    const { screen, ...rest } = await renderRecord();
    await screen.getByRole("button", { name: "More contact actions" }).click();
    await expect
      .poll(() =>
        screen
          .getByRole("menuitem")
          .elements()
          .map((item) => item.textContent),
      )
      .toEqual([
        "Edit contact",
        "Merge with another contact",
        "Export to vCard",
        "Delete",
      ]);
    await screen.getByRole("menuitem", { name }).click();
    return { screen, ...rest };
  };

  it("names the contact, the role and the practice", async () => {
    const { screen } = await renderRecord();

    await expect
      .element(screen.getByRole("heading", { level: 1 }))
      .toHaveTextContent("Ada Lovelace");
    await expect
      .poll(
        () =>
          screen.container.querySelector('[data-region="header"]')?.textContent,
      )
      .toContain("CTO at Harbor");
    await expect
      .element(screen.getByRole("link", { name: "Harbor" }))
      .toHaveAttribute("href", "/companies/1/show");
  });

  it("shows Contacts then the contact's full name in the top bar", async () => {
    const screen = await render(
      <StoryWrapper
        data={{
          contacts: [
            buildContact({ id: 1, first_name: "Avery", last_name: "Test" }),
          ],
        }}
        layout={({ children }) => (
          <>
            <Topbar />
            {children}
          </>
        )}
      >
        <ContactShow resource="contacts" id={1} />
      </StoryWrapper>,
    );

    const items = screen
      .getByRole("navigation", { name: "Breadcrumb" })
      .getByRole("listitem");
    await expect
      .element(items.first().getByRole("link", { name: "Contacts" }))
      .toHaveAttribute("href", "/contacts");
    await expect.element(items.last()).toHaveTextContent("Avery Test");
    await expect.element(items.last()).toHaveAttribute("aria-current", "page");
  });

  it("opens the edit form from More contact actions", async () => {
    const { screen } = await chooseAction("Edit contact");

    await expect
      .element(screen.getByTestId("location"))
      .toHaveTextContent("/contacts/1");
    await expect
      .element(screen.getByLabelText(/first name/i))
      .toHaveValue("Ada");
  });

  it("opens the merge dialog from More contact actions", async () => {
    const { screen } = await chooseAction("Merge with another contact");

    await expect
      .element(screen.getByRole("dialog", { name: "Merge Contact" }))
      .toBeVisible();
  });

  it("downloads a vCard from More contact actions", async () => {
    const downloads: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      downloads.push(this.download);
    });

    await chooseAction("Export to vCard");

    await expect.poll(() => downloads).toEqual(["Ada_Lovelace.vcf"]);
  });

  it("deletes the contact from More contact actions, with an undo", async () => {
    const { screen } = await chooseAction("Delete");

    await expect
      .element(screen.getByRole("button", { name: /undo/i }))
      .toBeVisible();
    await expect
      .element(screen.getByTestId("location"))
      .toHaveTextContent("/contacts");
    await expect
      .element(screen.getByText("Ada Lovelace"))
      .not.toBeInTheDocument();
  });

  it("changes the status from the header chip", async () => {
    const { screen, dataProvider } = await renderRecord();
    const headerChip = (status: string) =>
      screen.getByRole("button", { name: `Status: ${status}` }).first();
    await headerChip("Hot").click();

    await screen.getByRole("menuitemradio", { name: "Warm" }).click();

    await expect.element(headerChip("Warm")).toBeVisible();
    await expect
      .poll(async () => {
        const { data } = await dataProvider.getOne("contacts", { id: 1 });
        return data.status;
      })
      .toBe("warm");
  });

  it("adds a task from Add follow-up", async () => {
    const { screen, dataProvider } = await renderRecord();

    await screen.getByRole("button", { name: "Add follow-up" }).first().click();

    const dialog = screen.getByRole("dialog", { name: /Ada Lovelace/ });
    await dialog.getByLabelText(/Description/).fill("Confirm the office line");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    const { data: tasks } = await dataProvider.getList("tasks", {
      filter: { contact_id: 1 },
      pagination: { page: 1, perPage: 10 },
      sort: { field: "id", order: "ASC" },
    });
    expect(tasks).toMatchObject([
      { contact_id: 1, text: "Confirm the office line" },
    ]);
  });

  describe("on the Supabase backend", () => {
    const EMAIL = "ada@example.com";
    const PHONE = "(263) 963-6427";
    let restrictions: { reason_code: string }[];
    let savedRecipients: Record<string, unknown>[];
    let servedViews: Record<string, unknown[]>;

    beforeEach(() => {
      restrictions = [];
      servedViews = {};
      savedRecipients = [];
      serve.mockImplementation((path, body) => {
        if (path === "rpc/create_outreach_draft") {
          savedRecipients = JSON.parse(body).p_draft.recipients;
          return Response.json([{ revision_number: 1 }]);
        }
        return Response.json(servedViews[path] ?? readView(path));
      });
      config.supabaseUrl = "http://crm.invalid";
      return () => {
        delete config.supabaseUrl;
      };
    });

    const readView = (view: string) => {
      const channel = {
        contact_id: 1,
        scope: "direct",
        company_id: null,
        is_eligible: restrictions.length === 0,
        denial: restrictions.length ? "contact_restricted" : null,
      };
      const views: Record<string, unknown[]> = {
        contact_restrictions: restrictions,
        contact_outreach_eligibility: [
          { ...channel, kind: "email", value: EMAIL },
          { ...channel, kind: "phone", value: PHONE },
        ],
        email_reply_matches: [{ email: EMAIL, contact_id: 1 }],
        crm_outreach_drafts: savedRecipients.map(() => ({
          id: 5,
          channel: "email",
          current_revision_id: 1,
          current_revision_number: 1,
        })),
        crm_outreach_draft_recipients: savedRecipients.map((recipient) => ({
          revision_id: 1,
          ...recipient,
        })),
        crm_outreach_draft_revisions: savedRecipients.map(() => ({
          id: 1,
          revision_number: 1,
        })),
      };
      return views[view] ?? [];
    };

    const eligibleEmail = {
      contact_id: 1,
      scope: "direct",
      company_id: null,
      kind: "email",
      value: EMAIL,
      is_eligible: true,
      denial: null,
    };
    const eligiblePhone = { ...eligibleEmail, kind: "phone", value: PHONE };
    const contactDenial = { is_eligible: false, denial: "contact_restricted" };

    const renderReachable = async (
      channelStatus: "blocked" | "direct" = "direct",
    ) => {
      const contact = buildReachableContact(channelStatus);
      const screen = await render(
        <StoryWrapper data={{ contacts: [contact] }}>
          <ContactShow resource="contacts" id={1} />
        </StoryWrapper>,
      );
      await expect.element(screen.getByText("Outreach drafts")).toBeVisible();
      const header = screen.container.querySelector('[data-region="header"]')!;
      // The Outreach drafts section below has a second one.
      const compose = screen
        .getByRole("button", { name: "Compose draft" })
        .first();
      expect(header.contains(compose.element())).toBe(true);
      return { screen, header, compose };
    };

    it("composes a draft from the header and lists it in Outreach drafts", async () => {
      const { screen, compose } = await renderReachable();
      const dialog = screen.getByRole("dialog");

      await compose.click();
      await dialog.getByLabelText(/Subject/).fill("Hello Ada");
      await dialog.getByLabelText(/Message/).fill("Synthetic text");
      await dialog.getByRole("button", { name: "Review draft" }).click();
      await dialog.getByRole("button", { name: "Save draft" }).click();

      const draft = screen.getByRole("article", { name: "v1" });
      await draft.getByRole("button", { name: "Hello Ada Version 1" }).click();
      await expect.element(draft).toMatchTextContent("Hello Ada");
      await expect.element(draft).toMatchTextContent(EMAIL);
      await expect.element(dialog).not.toBeInTheDocument();
    });

    it("orders Reach, Outreach drafts, Follow-ups then Details in the right column", async () => {
      const { screen } = await renderReachable();
      const aside = screen.container.querySelector(
        '[data-region="reach"]',
      )!.parentElement!;

      expect(
        [...aside.children].map((card) => card.getAttribute("data-region")),
      ).toEqual(["reach", "outreach-drafts", "follow-ups", "details"]);
    });

    const regionText = (region: string) =>
      document.querySelector(`[data-region="${region}"]`)?.textContent;

    it("shows one muted line in Reach when the contact has no channel", async () => {
      servedViews = { contact_outreach_eligibility: [] };

      const screen = await render(
        <StoryWrapper
          data={{ contacts: [buildContact({ id: 1, email_jsonb: [] })] }}
        >
          <ContactShow resource="contacts" id={1} />
        </StoryWrapper>,
      );

      await waitForOutreachCheck(screen);
      await expect
        .poll(() => regionText("reach"))
        .toBe("ReachNo email or phone number on file.");
      await expect
        .poll(() => regionText("outreach-drafts"))
        .toBe(
          "Outreach draftsAdd an email address or phone number to compose a draft.",
        );
    });

    it("shows one muted line in Outreach drafts when there is no draft", async () => {
      await renderReachable();

      await expect
        .poll(() => regionText("outreach-drafts"))
        .toBe("Outreach draftsCompose draftNo outreach draft yet.");
    });

    it("labels a shared channel Read by several people", async () => {
      const office = "office@example.com";
      servedViews = {
        contact_outreach_eligibility: [
          eligibleEmail,
          { ...eligibleEmail, scope: "shared", company_id: 1, value: office },
        ],
      };

      const { screen } = await renderReachable();

      await expect
        .element(screen.getByRole("group", { name: office }))
        .toHaveTextContent(`${office}Shared officeRead by several people`);
      expect(getOutreachHrefs(screen.container)).toContain(`mailto:${EMAIL}`);
      expect(getOutreachHrefs(screen.container)).not.toContain(
        `mailto:${office}`,
      );
    });

    it("links Call to the dialer for a contact who may be reached", async () => {
      const { screen } = await renderReachable();

      await expect
        .element(screen.getByRole("link", { name: "Call" }))
        .toHaveAttribute("href", "tel:2639636427");
    });

    it("names the restriction above the header and makes Compose draft and Call unavailable", async () => {
      restrictions = [{ reason_code: "requested" }];

      const { screen, header, compose } = await renderReachable();

      const alert = screen.getByRole("alert");
      await expect
        .element(alert)
        .toHaveTextContent(
          "Do not contact: this person asked not to be contacted.",
        );
      expect(
        alert.element().compareDocumentPosition(header) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      await expect.element(compose).toBeDisabled();
      await expect
        .element(screen.getByRole("button", { name: "Call" }))
        .toBeDisabled();
      expect(getOutreachHrefs(screen.container)).toEqual([]);
    });

    // The page reads these separately, so one can be older than the others.
    it.each<{
      source: string;
      views: Record<string, unknown[]>;
      channelStatus?: "blocked";
    }>([
      {
        source: "restriction list",
        views: {
          contact_restrictions: [{ reason_code: "requested" }],
          contact_outreach_eligibility: [eligibleEmail, eligiblePhone],
        },
      },
      {
        source: "channels",
        views: {
          contact_outreach_eligibility: [
            { ...eligibleEmail, ...contactDenial },
            { ...eligiblePhone, ...contactDenial },
          ],
        },
      },
      {
        source: "email channel",
        views: {
          contact_outreach_eligibility: [
            { ...eligibleEmail, ...contactDenial },
            eligiblePhone,
          ],
        },
      },
      {
        source: "prospect status",
        channelStatus: "blocked",
        views: {},
      },
    ])(
      "makes Compose draft and Call unavailable when only the $source shows a contact restriction",
      async ({ views, channelStatus }) => {
        servedViews = views;

        const { screen, header, compose } =
          await renderReachable(channelStatus);

        await waitForOutreachCheck(screen);
        await expect.element(compose).toBeDisabled();
        await expect
          .element(screen.getByRole("button", { name: "Call" }))
          .toBeDisabled();
        expect(header.querySelector('a[href^="tel:"]')).toBeNull();
      },
    );

    it("keeps Compose draft and Call available when only the email address is restricted", async () => {
      servedViews = {
        contact_outreach_eligibility: [
          {
            ...eligibleEmail,
            is_eligible: false,
            denial: "channel_restricted",
          },
          eligiblePhone,
        ],
      };

      const { screen, compose } = await renderReachable();

      await expect.element(compose).toBeEnabled();
      await expect
        .element(screen.getByRole("link", { name: "Call" }))
        .toHaveAttribute("href", "tel:2639636427");
    });
  });
});

describe("follow-ups saved by the server", () => {
  let overdue: Task = {
    id: 7,
    contact_id: 1,
    sales_id: 2,
    type: "call",
    text: "Call back",
    due_date: "2025-01-06T15:00:00.000Z",
    done_date: null,
  };
  let commands: Record<string, any>[];
  let isClosedElsewhere: boolean;

  beforeEach(async () => {
    // A save still running when a test ends keeps its task pending in the next one.
    overdue = { ...overdue, id: Number(overdue.id) + 1 };
    commands = [];
    isClosedElsewhere = false;
    serve.mockImplementation((_path, body) => {
      commands = [...commands, JSON.parse(body)];
      return isClosedElsewhere
        ? Response.json(
            {
              code: "22023",
              message: "open follow-up not found",
              hint: "crm_followup_not_open",
            },
            { status: 400 },
          )
        : Response.json([{ result_entity_id: overdue.id }]);
    });
    return () => page.viewport(1280, 800);
  });

  describe.each([
    { layout: "desktop", isMobile: false, width: 1280, height: 800 },
    { layout: "mobile", isMobile: true, width: 390, height: 844 },
  ])("on $layout", ({ isMobile, width, height }) => {
    const renderFollowUp = async () => {
      mockIsMobile.mockReturnValue(isMobile);
      await page.viewport(width, height);
      const base = createDataProvider({
        db: createCrmDb({
          contacts: [buildContact({ id: 1 })],
          sales: [
            buildSale(),
            buildSale({ id: 2, first_name: "Jordan", last_name: "Reyes" }),
          ],
          tasks: [overdue],
        }),
        silent: true,
      });
      const screen = await render(
        <StoryWrapper
          dataProvider={{
            ...base,
            update: (resource: string, params: any) =>
              resource === "tasks"
                ? updateTask(params, base.update)
                : base.update(resource, params),
          }}
          initialEntries={["/?tab=tasks"]}
        >
          <ContactShow resource="contacts" id={1} />
        </StoryWrapper>,
      );
      const checkbox = isMobile
        ? screen.getByRole("checkbox")
        : screen.getByRole("checkbox", { name: "Mark done: Call back" });
      await expect.element(checkbox).toBeVisible();
      const openActions = () =>
        screen
          .getByRole("button", {
            name: isMobile ? "task actions" : "Call back",
          })
          .click();
      return { screen, checkbox, openActions };
    };

    it("names the one person the follow-up is assigned to", async () => {
      const { screen, openActions } = await renderFollowUp();

      await openActions();

      await expect
        .element(screen.getByText("Assigned to Jordan Reyes"))
        .toBeVisible();
      expect(screen.getByText(/Assigned to/).all()).toHaveLength(1);
    });

    it("sends one complete command once the toast closes", async () => {
      const { screen, checkbox } = await renderFollowUp();

      await checkbox.click();
      await screen.getByRole("button", { name: "Close toast" }).click();

      await expect
        .poll(() => commands)
        .toEqual([
          {
            p_request_key: expect.any(String),
            p_operation: "complete_task",
            p_payload: { task_id: overdue.id },
          },
        ]);
      await expect.element(checkbox).toBeChecked();
      await expect.element(screen.getByText("Overdue")).not.toBeInTheDocument();
    });

    it("sends a reschedule command", async () => {
      const { screen, openActions } = await renderFollowUp();

      await openActions();
      await screen
        .getByRole("menuitem", { name: "Postpone to tomorrow" })
        .click();

      await expect
        .poll(() => commands)
        .toMatchObject([
          {
            p_operation: "reschedule_task",
            p_payload: { task_id: overdue.id },
          },
        ]);
    });

    it("says so when a new due date from the edit form is refused", async () => {
      isClosedElsewhere = true;
      const { screen, openActions } = await renderFollowUp();

      await openActions();
      await screen.getByRole("menuitem", { name: "Edit" }).click();
      const dialog = screen.getByRole("dialog");
      await expect
        .element(dialog.getByLabelText(/Description/))
        .toHaveValue("Call back");
      await dialog.getByLabelText(/Due date/).fill("2027-01-08T15:30");
      await dialog.getByRole("button", { name: "Save" }).click();
      if (!isMobile) {
        await screen.getByRole("button", { name: "Close toast" }).click();
      }

      await expect
        .element(
          screen.getByText(
            "This follow-up is already completed, so nothing was saved.",
          ),
        )
        .toBeVisible();
      expect(commands).toMatchObject([
        {
          p_operation: "reschedule_task",
          p_payload: {
            task_id: overdue.id,
            due_date: new Date("2027-01-08T15:30").toISOString(),
          },
        },
      ]);
    });

    it("says so when the follow-up was already completed elsewhere", async () => {
      isClosedElsewhere = true;
      const { screen, checkbox, openActions } = await renderFollowUp();

      await openActions();
      await screen
        .getByRole("menuitem", { name: "Postpone to next week" })
        .click();

      await expect
        .element(
          screen.getByText(
            "This follow-up is already completed, so nothing was saved.",
          ),
        )
        .toBeVisible();
      await expect.element(checkbox).not.toBeChecked();
    });
  });
});

/** Compose draft and Call are also unavailable while the check runs. */
const waitForOutreachCheck = async (
  screen: Awaited<ReturnType<typeof render>>,
) => {
  await expect
    .element(screen.getByText("Checking contact restrictions"))
    .not.toBeInTheDocument();
};

const LocationDisplay = () => (
  <output data-testid="location">{useLocation().pathname}</output>
);

const buildReachableContact = (channel_status: "blocked" | "direct") => ({
  ...buildContact({
    id: 1,
    email_jsonb: [{ email: "ada@example.com", type: "Work" }],
    phone_jsonb: [{ number: "(263) 963-6427", type: "Work" }],
  }),
  prospect: { channel_status, outreach_channel: null },
});

/** Sorted and without repeats: the desktop header links the phone number again. */
const getOutreachHrefs = (container: HTMLElement) => {
  const links = container.querySelectorAll(
    'a[href^="mailto:"], a[href^="tel:"]',
  );
  return [
    ...new Set(Array.from(links, (link) => link.getAttribute("href"))),
  ].sort();
};
