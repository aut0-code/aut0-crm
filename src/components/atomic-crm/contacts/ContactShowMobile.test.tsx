import { useLocation } from "react-router";
import type { DataProvider } from "ra-core";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";

import { createDataProvider } from "@/components/atomic-crm/providers/fakerest";
import { buildContact, createCrmDb, StoryWrapper } from "@/test/StoryWrapper";
import { config } from "../root/config";
import type { ContactNote, Task } from "../types";
import { ContactShow } from "./ContactShow";

const { serve } = vi.hoisted(() => ({
  serve: vi.fn<(path: string, body: string) => Response>(),
}));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => true }));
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

const EMAIL = "ada@example.com";
const PHONE = "(263) 963-6427";
const RETRIES_TIMEOUT_MS = 12_000;
const NOTE = "Confirmed the office line";
const FOLLOW_UP = "Send the sample summary";
const ADDED_FOLLOW_UP = "Call about the pilot";
const UNCHECKED = "Contact restrictions are not confirmed.";

const contact = {
  ...buildContact({
    id: 1,
    nb_tasks: 1,
    email_jsonb: [{ email: EMAIL, type: "Work" }],
    phone_jsonb: [{ number: PHONE, type: "Work" }],
  }),
  prospect: { channel_status: "direct" as const, outreach_channel: null },
};
const data = {
  contacts: [contact],
  contact_notes: [
    {
      id: 1,
      contact_id: 1,
      text: NOTE,
      date: "2025-01-01T10:00:00.000Z",
      sales_id: 0,
      status: "warm",
    } as ContactNote,
  ],
  tasks: [
    {
      id: 1,
      contact_id: 1,
      type: "call",
      text: FOLLOW_UP,
      due_date: "2030-01-01T10:00:00.000Z",
      sales_id: 0,
    } as Task,
  ],
};

let restrictions: { reason_code: string }[];
let hasFailedCheck: boolean;
let savedRecipients: Record<string, unknown>[];

const serveView = (path: string, body: string) => {
  if (path === "rpc/create_outreach_draft") {
    savedRecipients = JSON.parse(body).p_draft.recipients;
    return Response.json([{ revision_number: 1 }]);
  }
  if (hasFailedCheck && path === "contact_restrictions") {
    return Response.json({ message: "Synthetic failure" }, { status: 400 });
  }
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
  return Response.json(views[path] ?? []);
};

const LocationDisplay = () => (
  <output data-testid="search">{useLocation().search}</output>
);

const renderPhone = ({
  search = "",
  dataProvider,
}: { search?: string; dataProvider?: Partial<DataProvider> } = {}) =>
  render(
    <StoryWrapper
      data={data}
      dataProvider={dataProvider}
      initialEntries={[`/${search}`]}
    >
      <LocationDisplay />
      <ContactShow resource="contacts" id={1} />
    </StoryWrapper>,
  );

type Screen = Awaited<ReturnType<typeof renderPhone>>;

const tab = (screen: Screen, name: string) =>
  screen.getByRole("tab", { name, exact: true });

const compose = (screen: Screen) =>
  screen.getByRole("button", { name: "Compose draft" });

const checks = ["restrictions", "prospect status"] as const;

/** Each check answers until it is told to fail, as after a lost connection. */
const renderWithFailingCheck = async (check: (typeof checks)[number]) => {
  const base = createDataProvider({ db: createCrmDb(data), silent: true });
  let isProspectFailing = false;
  const screen = await renderPhone({
    dataProvider: {
      getOne: async (resource, params) => {
        const answer = await base.getOne(resource, params);
        // Decided on answering: a request can already be running when it starts to fail.
        if (isProspectFailing && params.meta?.prospect) {
          throw new Error("Synthetic failure");
        }
        return answer;
      },
    },
  });
  await expect.element(compose(screen)).toBeEnabled();
  const setFailing = (isFailing: boolean) => {
    if (check === "restrictions") hasFailedCheck = isFailing;
    else isProspectFailing = isFailing;
  };
  return { screen, setFailing };
};

const phoneLinks = () => document.querySelectorAll('a[href^="tel:"]').length;

describe("ContactShow on a phone", () => {
  beforeEach(async () => {
    restrictions = [];
    hasFailedCheck = false;
    savedRecipients = [];
    serve.mockImplementation(serveView);
    config.supabaseUrl = "http://crm.invalid";
    await page.viewport(390, 844);
    return () => {
      delete config.supabaseUrl;
      vi.restoreAllMocks();
    };
  });

  it("composes and saves a draft from above the tabs while Timeline is open", async () => {
    const screen = await renderPhone();
    const dialog = screen.getByRole("dialog");
    await expect
      .element(tab(screen, "Timeline"))
      .toHaveAttribute("aria-selected", "true");

    await compose(screen).click();
    await dialog.getByLabelText(/Subject/).fill("Hello Ada");
    await dialog.getByLabelText(/Message/).fill("Synthetic text");
    await dialog.getByRole("button", { name: "Review draft" }).click();
    await dialog.getByRole("button", { name: "Save draft" }).click();

    await expect.element(dialog).not.toBeInTheDocument();
    await expect.element(compose(screen)).toHaveFocus();
    await tab(screen, "Details").click();
    const draft = screen.getByRole("article", { name: "v1" });
    await expect.element(draft).toMatchTextContent("Hello Ada");
    await expect.element(draft).toMatchTextContent("Pending approval");
    expect(savedRecipients).toMatchObject([
      { contact_id: 1, recipient_address: EMAIL, subject: "Hello Ada" },
    ]);
  });

  it("gives Compose draft two thirds of the row and Call one third", async () => {
    const screen = await renderPhone();
    const call = screen.getByRole("link", { name: "Call" });
    await expect.element(call).toHaveAttribute("href", "tel:2639636427");

    const [composeBox, callBox] = [compose(screen), call].map((action) =>
      action.element().getBoundingClientRect(),
    );

    expect(composeBox.width / callBox.width).toBeCloseTo(2, 1);
    expect([composeBox.height, callBox.height]).toEqual([46, 46]);
  });

  it("offers no Compose draft or Call for a restricted contact", async () => {
    restrictions = [{ reason_code: "requested" }];

    const screen = await renderPhone();

    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent(
        "Do not contact: this person asked not to be contacted.",
      );
    await expect.element(compose(screen)).toBeDisabled();
    await expect
      .element(screen.getByRole("button", { name: "Call" }))
      .toBeDisabled();
    expect(phoneLinks()).toBe(0);
  });

  it("offers no Compose draft or Call when the restriction check fails", async () => {
    hasFailedCheck = true;

    const screen = await renderPhone({ search: "?tab=details" });

    await expect
      .element(screen.getByText(/Contact restrictions could not be loaded/), {
        timeout: RETRIES_TIMEOUT_MS,
      })
      .toBeVisible();
    await expect.element(compose(screen).first()).toBeDisabled();
    await expect
      .element(screen.getByRole("button", { name: "Call" }))
      .toBeDisabled();
    expect(phoneLinks()).toBe(0);
  });

  it.each(checks)(
    "withdraws Compose draft and Call while a failed refresh of the %s is retried",
    async (check) => {
      const { screen, setFailing } = await renderWithFailingCheck(check);

      setFailing(true);
      await tab(screen, "Details").click();

      await expect
        .element(screen.getByRole("button", { name: "Call" }))
        .toBeDisabled();
      expect(compose(screen).first().element()).toBeDisabled();
      await expect
        .element(screen.getByText(/Contact restrictions could not be loaded/))
        .not.toBeInTheDocument();

      setFailing(false);

      await expect
        .element(compose(screen).first(), { timeout: RETRIES_TIMEOUT_MS })
        .toBeEnabled();
      await expect
        .element(screen.getByRole("link", { name: "Call" }))
        .toBeVisible();
    },
  );

  it("warns in both draft steps while a failed restriction check is retried", async () => {
    const { screen, setFailing } = await renderWithFailingCheck("restrictions");
    const dialog = screen.getByRole("dialog");
    const warning = dialog.getByText(UNCHECKED);

    setFailing(true);
    await tab(screen, "Details").click();
    await expect
      .element(screen.getByRole("button", { name: "Call" }))
      .toBeDisabled();
    await compose(screen).last().click();
    await expect.element(dialog).toBeVisible();

    // Not awaited: the warning also shows once the retries have run out.
    expect(warning.query()).toBeVisible();
    await dialog.getByLabelText(/Subject/).fill("Hello Ada");
    await dialog.getByLabelText(/Message/).fill("Synthetic text");
    await dialog.getByRole("button", { name: "Review draft" }).click();
    await expect
      .element(dialog.getByRole("button", { name: "Save draft" }))
      .toBeVisible();
    expect(warning.query()).toBeVisible();
  });

  it("keeps the Follow-ups count current as follow-ups are added, done, reopened and deleted", async () => {
    const base = createDataProvider({ db: createCrmDb(data), silent: true });
    const screen = await renderPhone({
      search: "?tab=tasks",
      dataProvider: {
        ...base,
        // Like the contacts table, which has no count: only the summary read does.
        update: async (resource, params) => {
          const result = await base.update(resource, params);
          if (resource !== "contacts") return result;
          const { nb_tasks: _count, ...row } = result.data;
          return { ...result, data: row };
        },
      } as DataProvider,
    });
    await expect.element(tab(screen, "Follow-ups 1")).toBeVisible();

    await screen.getByRole("button", { name: "Add follow-up" }).click();
    const dialog = screen.getByRole("dialog");
    await dialog.getByLabelText(/description/i).fill(ADDED_FOLLOW_UP);
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect.element(screen.getByText(ADDED_FOLLOW_UP)).toBeVisible();
    await expect.element(tab(screen, "Follow-ups 2")).toBeVisible();

    const checkbox = screen.getByRole("checkbox", {
      name: new RegExp(ADDED_FOLLOW_UP),
    });
    await checkbox.click();
    // The follow-up is only saved as done once its undo toast closes.
    await expect
      .element(screen.getByRole("button", { name: "Undo" }))
      .toBeVisible();
    await screen.getByRole("button", { name: "Close toast" }).first().click();
    await expect.element(tab(screen, "Follow-ups 1")).toBeVisible();

    await checkbox.click();
    await expect.element(tab(screen, "Follow-ups 2")).toBeVisible();

    await screen.getByRole("button", { name: ADDED_FOLLOW_UP }).click();
    await screen.getByRole("menuitem", { name: "Delete" }).click();
    await expect.element(tab(screen, "Follow-ups 1")).toBeVisible();
  });

  it.each([
    { search: "", name: "Timeline", content: NOTE },
    { search: "?tab=notes", name: "Timeline", content: NOTE },
    { search: "?tab=tasks", name: "Follow-ups 1", content: FOLLOW_UP },
    { search: "?tab=details", name: "Details", content: "Outreach drafts" },
  ])("opens $name for the address '$search'", async (example) => {
    const screen = await renderPhone(example);

    await expect
      .element(tab(screen, example.name))
      .toHaveAttribute("aria-selected", "true");
    await expect.element(screen.getByText(example.content)).toBeVisible();
  });

  it("puts the chosen tab in the address", async () => {
    const screen = await renderPhone();

    await tab(screen, "Follow-ups 1").click();

    await expect
      .element(screen.getByTestId("search"))
      .toHaveTextContent("?tab=tasks");
    await expect.element(screen.getByText(FOLLOW_UP)).toBeVisible();
  });

  it("opens the edit form over the record", async () => {
    const screen = await renderPhone();

    await screen.getByRole("button", { name: "More contact actions" }).click();
    await screen.getByRole("menuitem", { name: "Edit contact" }).click();

    await expect
      .element(screen.getByRole("dialog").getByLabelText(/first name/i))
      .toHaveValue("Ada");
  });

  it("shows a skeleton while loading, then lets a failed load be retried", async () => {
    const base = createDataProvider({ db: createCrmDb(data), silent: true });
    let isOffline = true;
    let settle = () => {};
    const isSettled = new Promise<void>((resolve) => {
      settle = resolve;
    });
    const screen = await renderPhone({
      dataProvider: {
        getOne: async (resource, params) => {
          if (resource !== "contacts") return base.getOne(resource, params);
          await isSettled;
          if (isOffline) throw new Error("Synthetic failure");
          return base.getOne(resource, params);
        },
      },
    });
    await expect
      .element(screen.getByRole("status", { name: "Loading..." }))
      .toBeVisible();

    settle();
    const alert = screen.getByRole("alert");
    await expect.element(alert).toMatchTextContent("Error loading contact");
    isOffline = false;
    await alert.getByRole("button", { name: "Retry" }).click();

    await expect
      .element(screen.getByRole("heading", { name: "Ada Lovelace" }))
      .toBeVisible();
  });
});
