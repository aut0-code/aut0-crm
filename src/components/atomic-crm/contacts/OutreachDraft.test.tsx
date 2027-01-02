import { focusManager } from "@tanstack/react-query";
import type { ComponentProps } from "react";
import { render } from "vitest-browser-react";
import { page as browserPage, userEvent } from "vitest/browser";

import { createDataProvider } from "@/components/atomic-crm/providers/fakerest";
import { buildContact, createCrmDb, StoryWrapper } from "@/test/StoryWrapper";
import type {
  DraftDecision,
  DraftRecipient,
} from "../providers/supabase/compose-draft";
import { Layout } from "../layout/Layout";
import { ContactShow } from "./ContactShow";

type Row = Record<string, unknown>;

const { mockIsMobile, serve, getSession } = vi.hoisted(() => {
  window._atomicCrmConfig = {
    supabaseUrl: "http://crm.invalid",
    supabasePublishableKey: "test-key",
  };
  return {
    mockIsMobile: vi.fn(),
    serve: vi.fn<(path: string, body: string) => Promise<Response>>(),
    getSession: vi.fn(),
  };
});
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: mockIsMobile }));
vi.mock("../providers/supabase/supabase", async () => {
  const { createClient } = await import("@supabase/supabase-js");
  const client = createClient("http://crm.invalid", "test-key", {
    auth: { persistSession: false },
    global: {
      fetch: (input, init) =>
        serve(
          new URL(String(input)).pathname.replace("/rest/v1/", ""),
          String(init?.body ?? ""),
        ),
    },
  });
  client.auth.getSession = getSession;
  return { getSupabaseClient: () => client };
});

const AVERY = 1;
const BLAKE = 2;
const HARBOR = 10;
const EMAIL = "avery@example.invalid";
const PHONE = "+1 555 010 0100";
const OFFICE = "office@example.invalid";
const INBOX = { account_id: "a".repeat(64), account_email: "me@aut0.invalid" };
const TEAMMATE_INBOX_ID = "b".repeat(64);
const SUBJECT = "Hello Dr. Test";
const BODY = "First line\n\nSecond line";

const VIEWPORTS = [
  { surface: "desktop aside", width: 1280, height: 800 },
  { surface: "mobile details", width: 390, height: 844 },
];

const directEmail = {
  contact_id: AVERY,
  scope: "direct",
  company_id: null as number | null,
  kind: "email",
  value: EMAIL,
  is_eligible: true,
  denial: null as string | null,
};
const directPhone = { ...directEmail, kind: "phone", value: PHONE };
const officeEmail = {
  ...directEmail,
  scope: "shared",
  company_id: HARBOR,
  value: OFFICE,
};

const buildRecipient = (
  overrides: Partial<DraftRecipient> = {},
): DraftRecipient => ({
  contact_id: AVERY,
  channel_scope: "direct",
  company_id: null,
  recipient_address: EMAIL,
  subject: SUBJECT,
  body: BODY,
  deal_id: null,
  ...overrides,
});

let views: Record<string, Row[]>;
let revisions: DraftRecipient[][];
let senders: (string | null)[];
let sendingInbox: typeof INBOX | null;
let decisions: Pick<DraftDecision, "revision_id" | "decision">[];
let writes: string[];
let refusalHint: string | null;

const saveRevision = (path: string, body: string) => {
  writes = [...writes, path];
  if (refusalHint) {
    return Response.json(
      { message: "raw error", hint: refusalHint },
      { status: 400 },
    );
  }
  const args = JSON.parse(body);
  revisions = [...revisions, args.p_recipients ?? args.p_draft.recipients];
  senders = [
    ...senders,
    args.p_sender_account_id ??
      args.p_draft?.sender_account_id ??
      senders.at(-1) ??
      null,
  ];
  return Response.json([{ revision_number: revisions.length }]);
};

const servePostgrest = async (path: string, body: string) => {
  if (path === "rpc/get_campaign_sending") {
    return Response.json({ default_inbox: sendingInbox });
  }
  if (path.startsWith("rpc/")) return saveRevision(path, body);
  const current = revisions.at(-1) ?? [];
  const tables: Record<string, Row[]> = {
    ...views,
    crm_outreach_drafts: revisions.length
      ? [
          {
            id: 5,
            channel: current[0].subject === null ? "text" : "email",
            current_revision_id: revisions.length,
            current_revision_number: revisions.length,
          },
        ]
      : [],
    crm_outreach_draft_recipients: current.map((recipient) => ({
      revision_id: revisions.length,
      ...recipient,
    })),
    crm_outreach_draft_revisions: revisions.map((_, index) => ({
      id: index + 1,
      revision_number: index + 1,
      sender_account_id: senders[index] ?? null,
    })),
    crm_outreach_approval_decisions: decisions,
  };
  if (path === "crm_outreach_approval_state") {
    const headers = { "Content-Range": `*/${revisions.length ? 1 : 0}` };
    return new Response(null, { headers });
  }
  return Response.json(tables[path] ?? []);
};

const signIn = (app_metadata: Row) =>
  getSession.mockResolvedValue({
    data: { session: { user: { app_metadata } } },
    error: null,
  });

const restrictAvery = () => {
  views = {
    ...views,
    contact_restrictions: [{ contact_id: AVERY, reason_code: "requested" }],
    contact_outreach_eligibility: [
      { ...directEmail, is_eligible: false, denial: "contact_restricted" },
    ],
  };
};

const addLegalRestriction = () => {
  views = {
    ...views,
    contact_restrictions: [
      ...views.contact_restrictions,
      { contact_id: AVERY, reason_code: "legal" },
    ],
  };
};

const defer = () => {
  let release = () => {};
  const isReleased = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { release: () => release(), isReleased };
};

const refetchOnFocus = () => {
  focusManager.setFocused(false);
  focusManager.setFocused(true);
};

const holdFirstSave = () => {
  let release = () => {};
  const isReleased = new Promise<void>((resolve) => {
    release = resolve;
  });
  serve.mockImplementation(async (path, body) => {
    if (path === "rpc/create_outreach_draft" && writes.length === 0) {
      const response = saveRevision(path, body);
      await isReleased;
      return response;
    }
    return servePostgrest(path, body);
  });
  return () => release();
};

/** Once the check is done, no warning leaves the dialog and moves its buttons. */
const openContact = async (
  options: Parameters<typeof openUncheckedContact>[0],
) => {
  const opened = await openUncheckedContact(options);
  await expect
    .element(opened.screen.getByText("Outreach drafts", { exact: true }))
    .toBeInTheDocument();
  await expect
    .element(opened.screen.getByText("Checking contact restrictions"))
    .not.toBeInTheDocument();
  return opened;
};

const openUncheckedContact = async ({
  width,
  height,
  layout,
  prospectRead,
}: {
  width: number;
  height: number;
  /** Holds the prospect status, the other half of the contact check. */
  prospectRead?: Promise<void>;
  layout?: ComponentProps<typeof StoryWrapper>["layout"];
}) => {
  await browserPage.viewport(width, height);
  mockIsMobile.mockReturnValue(width < 768);
  const contact = buildContact({
    id: AVERY,
    first_name: "Avery",
    last_name: "Test",
    email_jsonb: [],
    phone_jsonb: [],
  });
  const dataProvider = createDataProvider({
    db: createCrmDb({ contacts: [contact] }),
    silent: true,
  });
  const getOne: typeof dataProvider.getOne = async (resource, params) => {
    if (params.meta?.prospect) await prospectRead;
    return dataProvider.getOne(resource, params);
  };
  const screen = await render(
    <StoryWrapper
      dataProvider={{ ...dataProvider, getOne }}
      initialEntries={["/?tab=details"]}
      layout={layout}
    >
      <ContactShow resource="contacts" id={AVERY} />
    </StoryWrapper>,
  );
  const dialog = screen.getByRole("dialog");
  const card = (version: number) =>
    screen.getByRole("article", { name: `v${version}` });
  return {
    screen,
    dialog,
    card,
    openCard: async (version: number) => {
      await expect.element(card(version)).toBeVisible();
      const closed = card(version).getByRole("button", { expanded: false });
      if (width >= 768 && closed.query()) await closed.click();
      return card(version);
    },
    // The first one is with the contact's name, and unavailable for a restricted contact.
    compose: screen.getByRole("button", { name: "Compose draft" }).nth(1),
    review: dialog.getByRole("button", { name: "Review draft" }),
    save: dialog.getByRole("button", { name: /^save/i }),
  };
};

const expectNoSendOrApprove = async () => {
  const names = Array.from(
    document.querySelectorAll("button, a, [role=button]"),
    (action) => action.getAttribute("aria-label") ?? action.textContent,
  );
  expect(names).not.toEqual([]);
  expect(names.filter((name) => /send|approve|deliver/i.test(name!))).toEqual(
    [],
  );
};

beforeEach(() => {
  views = {
    contact_restrictions: [],
    contact_outreach_eligibility: [directEmail],
    email_reply_matches: [
      { email: EMAIL, contact_id: AVERY },
      { email: OFFICE, contact_id: null },
    ],
  };
  revisions = [];
  senders = [];
  sendingInbox = null;
  decisions = [];
  writes = [];
  refusalHint = null;
  serve.mockImplementation(servePostgrest);
  signIn({});
  return () => {
    focusManager.setFocused(undefined);
    vi.restoreAllMocks();
  };
});

describe.each(VIEWPORTS)("OutreachDraft in the $surface", (viewport) => {
  it("composes, reviews and saves a draft that is there after a reload", async () => {
    const first = await openContact(viewport);
    await expect
      .element(first.screen.getByText("No outreach draft yet."))
      .toBeVisible();

    await first.compose.click();
    await first.dialog.getByLabelText(/Subject/).fill(SUBJECT);
    await first.dialog.getByLabelText(/Message/).fill(BODY);
    await first.review.click();

    await expect
      .element(first.dialog.getByText("Review exact draft"))
      .toHaveFocus();
    await expect
      .element(first.dialog.getByText(EMAIL, { exact: true }))
      .toBeVisible();
    await expect.element(first.dialog.getByText(SUBJECT)).toBeVisible();
    await expect
      .element(first.dialog.getByText(/First line\s+Second line/))
      .toBeVisible();
    expect(writes).toEqual([]);

    await first.save.click();

    await expect.element(first.card(1)).toBeVisible();
    await expect.element(first.dialog).not.toBeInTheDocument();
    expect(document.activeElement).not.toBe(document.body);
    expect(revisions).toEqual([[buildRecipient()]]);

    await first.screen.unmount();
    const { card, openCard } = await openContact(viewport);
    await openCard(1);

    await expect.element(card(1)).toMatchTextContent(EMAIL);
    await expect.element(card(1)).toMatchTextContent(SUBJECT);
    await expect.element(card(1).getByText(/First line/)).toBeVisible();
    await expect.element(card(1)).toMatchTextContent(/Pending approval: a/);
    await expect.element(card(1)).toMatchTextContent(/Delivery is off/);
    await expectNoSendOrApprove();
  });

  it("review names the sending inbox", async () => {
    sendingInbox = INBOX;
    const { screen, compose, dialog, review, save, card, openCard } =
      await openContact(viewport);
    await compose.click();
    await expect.element(dialog.getByText(INBOX.account_email)).toBeVisible();
    await dialog.getByLabelText(/Subject/).fill(SUBJECT);
    await dialog.getByLabelText(/Message/).fill(BODY);

    await review.click();

    await expect.element(save).toBeEnabled();
    expect(readTerms(dialog.element())).toEqual([
      "From",
      "To",
      "Subject",
      "Message",
    ]);
    await expect
      .element(dialog.getByRole("definition").first())
      .toHaveTextContent(INBOX.account_email);
    expectNoSidewaysScroll(dialog.element());

    await save.click();
    await openCard(1);
    expect(senders).toEqual([INBOX.account_id]);

    await screen.getByRole("button", { name: "Edit draft v1" }).click();
    await dialog.getByLabelText(/Message/).fill("Edited text");
    await review.click();
    await save.click();
    await expect.element(card(2)).toBeVisible();
    expect(senders).toEqual([INBOX.account_id, INBOX.account_id]);
  });

  it("no inbox still saves and offers Connect Google", async () => {
    const { compose, dialog, review, save, openCard } =
      await openContact(viewport);
    const expectOffer = async () => {
      await expect
        .element(dialog.getByText("No inbox is connected."))
        .toBeVisible();
      await expect
        .element(dialog.getByRole("link", { name: "Connect Google" }))
        .toHaveAttribute("href", "/settings/google");
      expectNoSidewaysScroll(dialog.element());
    };
    await compose.click();
    await expectOffer();
    await dialog.getByLabelText(/Subject/).fill(SUBJECT);
    await dialog.getByLabelText(/Message/).fill(BODY);

    await review.click();
    await expectOffer();
    await save.click();

    await expect
      .element(await openCard(1))
      .toMatchTextContent(/Pending approval: a/);
    expect(senders).toEqual([null]);
  });

  it.each(["Spring visit", "Spring  visit"])(
    "shows the subject %j exactly as it is saved",
    async (subject) => {
      const { compose, dialog, review, save, openCard } =
        await openContact(viewport);
      const readText = (text: Element) => (text as HTMLElement).innerText;
      await compose.click();
      await dialog.getByLabelText(/Subject/).fill(subject);
      await dialog.getByLabelText(/Message/).fill(BODY);

      await review.click();

      await expect.element(save).toBeVisible();
      expect(readText(dialog.getByText(/^Spring\s+visit$/).element())).toBe(
        subject,
      );
      await save.click();
      const texts = (await openCard(1)).getByText(/^Spring\s+visit$/);
      expect(new Set(texts.elements().map(readText))).toEqual(
        new Set([subject]),
      );
      expect(revisions).toEqual([[buildRecipient({ subject })]]);
    },
  );

  it("names the suppression reason on the draft and while composing", async () => {
    restrictAvery();
    revisions = [[buildRecipient()]];
    const { openCard, compose, dialog, review } = await openContact(viewport);
    const reason = /this person asked not to be contacted/;

    await expect.element(await openCard(1)).toMatchTextContent(reason);

    await compose.click();

    await expect.element(dialog.getByText(reason)).toBeVisible();
    await dialog.getByLabelText(/Subject/).fill(SUBJECT);
    await dialog.getByLabelText(/Message/).fill(BODY);
    await review.click();
    await expect.element(dialog.getByText("Review exact draft")).toBeVisible();
    await expect.element(dialog.getByText(reason)).toBeVisible();
  });

  it("names an unresolved shared address on the draft and while composing", async () => {
    views = { ...views, contact_outreach_eligibility: [officeEmail] };
    revisions = [
      [
        buildRecipient({
          channel_scope: "shared",
          company_id: HARBOR,
          recipient_address: OFFICE,
        }),
      ],
    ];
    const { card, openCard, compose, dialog } = await openContact(viewport);
    await openCard(1);

    await expect
      .element(card(1))
      .toMatchTextContent(/Unresolved shared address/);
    await expect.element(card(1)).toMatchTextContent("Shared by the practice");

    await compose.click();

    await expect
      .element(dialog.getByText(/Unresolved shared address/))
      .toBeVisible();
  });

  it("saves an edit of approved copy as a version that needs a new decision", async () => {
    revisions = [[buildRecipient()]];
    decisions = [{ revision_id: 1, decision: "approved" }];
    const first = await openContact(viewport);
    await first.openCard(1);
    await expect.element(first.card(1)).toMatchTextContent("Approved");
    await expect
      .element(first.card(1))
      .not.toMatchTextContent(/Pending approval/);

    await first.screen.getByRole("button", { name: "Edit draft v1" }).click();
    await expect
      .element(first.dialog.getByText(/v1 is approved/))
      .toBeVisible();
    await first.dialog.getByLabelText(/Message/).fill("Edited text");
    await first.review.click();
    await expect
      .element(first.dialog.getByText(/approval of v1 no longer applies/))
      .toBeVisible();
    await first.save.click();
    await expect.element(first.card(2)).toBeVisible();
    await first.screen.unmount();
    const { card, openCard } = await openContact(viewport);
    await openCard(2);

    await expect.element(card(2)).toMatchTextContent("Edited text");
    await expect.element(card(2)).toMatchTextContent(/Pending approval: a/);
    await expect
      .element(card(2))
      .toMatchTextContent(/approval of v1 no longer applies/);
    await expectNoSendOrApprove();
  });

  it("lets an agent session prepare a draft, but not send or approve one", async () => {
    signIn({ actor_type: "agent", crm_role: "agent" });
    revisions = [[buildRecipient()]];
    const { screen, openCard, review, save } = await openContact(viewport);

    await expect
      .element(screen.getByText(/cannot approve or send them/))
      .toBeVisible();
    await openCard(1);
    await expectNoSendOrApprove();

    await screen.getByRole("button", { name: "Edit draft v1" }).click();
    await expect.element(review).toBeVisible();
    await expectNoSendOrApprove();
    await review.click();
    await expect.element(save).toBeVisible();
    await expectNoSendOrApprove();
    await expect
      .element(screen.getByText("No inbox is connected."))
      .toBeVisible();
    await expect
      .element(screen.getByRole("link", { name: "Connect Google" }))
      .not.toBeInTheDocument();
  });
});

const readTerms = (dialog: Element) =>
  Array.from(dialog.querySelectorAll("dt"), (term) => term.textContent);

const expectNoSidewaysScroll = (dialog: Element) =>
  expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth);

// The dialog records its own height in a resize observer, which runs after the
// callbacks of a drawn frame. So one whole frame must pass before a comparison.
const settle = async (dialog: Element) => {
  await Promise.all(dialog.getAnimations().map(({ finished }) => finished));
  await new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(resolve)),
  );
};

describe("OutreachDraft", () => {
  const desktop = VIEWPORTS[0];

  it("says that drafts are loading", async () => {
    serve.mockImplementation((path, body) =>
      path === "crm_outreach_draft_recipients"
        ? new Promise(() => {})
        : servePostgrest(path, body),
    );

    const { screen, compose } = await openUncheckedContact(desktop);

    await expect
      .element(screen.getByRole("status", { name: "Loading outreach drafts" }))
      .toBeVisible();
    await expect.element(compose).not.toBeInTheDocument();
  });

  it("asks for an address when the contact has none", async () => {
    views = { ...views, contact_outreach_eligibility: [] };

    const { screen, compose } = await openContact(desktop);

    await expect
      .element(screen.getByText(/Add an email address or phone number/))
      .toBeVisible();
    await expect.element(compose).not.toBeInTheDocument();
  });

  it("shows the draft on retry after it could not be loaded", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    revisions = [[buildRecipient()]];
    serve.mockImplementation(async (path, body) =>
      path === "crm_outreach_draft_recipients"
        ? Response.json({ message: "synthetic failure" }, { status: 400 })
        : servePostgrest(path, body),
    );
    const { screen, card } = await openUncheckedContact(desktop);
    await expect
      .element(screen.getByText(/drafts could not be loaded/), {
        timeout: 12000,
      })
      .toBeVisible();

    serve.mockImplementation(servePostgrest);
    await screen.getByRole("button", { name: "Retry" }).click();

    await expect.element(card(1)).toMatchTextContent(SUBJECT);
  }, 20000);

  it("does not present restrictions as cleared when they could not be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    revisions = [[buildRecipient()]];
    serve.mockImplementation(async (path, body) =>
      path === "contact_outreach_eligibility"
        ? Response.json({ message: "synthetic failure" }, { status: 400 })
        : servePostgrest(path, body),
    );

    const { openCard, compose } = await openUncheckedContact(desktop);

    await expect
      .element(await openCard(1))
      .toMatchTextContent(/restrictions are not confirmed/);
    await expect.element(compose).toBeDisabled();
  });

  it.each([
    ["crm_draft_invalid", /check each address/],
    ["crm_draft_stale_revision", /newer version/],
    ["crm_draft_unchanged", /exactly this content/],
  ])(
    "keeps the text when the server refuses with %s",
    async (hint, message) => {
      refusalHint = hint;
      revisions = [[buildRecipient()]];
      const { screen, openCard, dialog, review, save } =
        await openContact(desktop);
      await openCard(1);
      await screen.getByRole("button", { name: "Edit draft v1" }).click();
      await dialog.getByLabelText(/Message/).fill("Refused text");
      await review.click();

      await save.click();

      await expect
        .element(dialog.getByRole("alert"))
        .toMatchTextContent(message);
      await dialog.getByRole("button", { name: "Back to editing" }).click();
      await expect
        .element(dialog.getByLabelText(/Message/))
        .toHaveValue("Refused text");
      expect(revisions).toHaveLength(1);
    },
  );

  it.each([
    { step: "writing", width: 1280 },
    { step: "writing", width: 390 },
    { step: "review", width: 1280 },
    { step: "review", width: 390 },
  ])(
    "keeps its buttons in place while the contact check finishes during $step at $width px",
    async ({ step, width }) => {
      revisions = [[buildRecipient()]];
      let release = () => {};
      const isReleased = new Promise<void>((resolve) => {
        release = resolve;
      });
      serve.mockImplementation(async (path, body) => {
        if (path === "contact_outreach_eligibility") await isReleased;
        return servePostgrest(path, body);
      });
      const { screen, openCard, dialog, review, save } =
        await openUncheckedContact({ width, height: 844 });
      await openCard(1);
      await screen.getByRole("button", { name: "Edit draft v1" }).click();
      await dialog.getByLabelText(/Message/).fill("Edited text");
      if (step === "review") await review.click();
      const action = step === "review" ? save : review;
      const warning = dialog.getByText(/restrictions are not confirmed/);
      await expect.element(warning).toBeVisible();
      await settle(dialog.element());
      const readBox = () => [
        action.element().getBoundingClientRect().top,
        dialog.element().getBoundingClientRect().height,
      ];
      const before = readBox();

      release();

      await expect.element(warning).not.toBeVisible();
      const after = readBox();
      expect(after[0]).toBeCloseTo(before[0], 0);
      expect(after[1]).toBeCloseTo(before[1], 0);
    },
  );

  describe.each([
    { step: "writing", width: 1280 },
    { step: "writing", width: 390 },
    { step: "review", width: 1280 },
    { step: "review", width: 390 },
  ])(
    "when the contact check finds two restrictions during $step at $width px",
    ({ step, width }) => {
      const openDraft = async (prospectRead?: Promise<void>) => {
        restrictAvery();
        addLegalRestriction();
        revisions = [[buildRecipient()]];
        const eligibility = defer();
        serve.mockImplementation(async (path, body) => {
          if (path === "contact_outreach_eligibility")
            await eligibility.isReleased;
          return servePostgrest(path, body);
        });
        const { screen, openCard, dialog, review, save } =
          await openUncheckedContact({ width, height: 844, prospectRead });
        await openCard(1);
        await screen.getByRole("button", { name: "Edit draft v1" }).click();
        await dialog.getByLabelText(/Message/).fill("Edited text");
        if (step === "review") await review.click();
        const action = step === "review" ? save : review;
        await expect.element(action).toBeVisible();
        await settle(dialog.element());
        const readBox = () => [
          action.element().getBoundingClientRect().top,
          dialog.element().getBoundingClientRect().height,
        ];
        return { dialog, action, readBox, eligibility };
      };

      it("keeps its height and buttons in place, and every line can be reached", async () => {
        const { dialog, action, readBox, eligibility } = await openDraft();
        const before = readBox();

        eligibility.release();

        const legal = dialog.getByText(/there is a legal restriction/);
        await expect.element(legal).toBeVisible();
        await expect
          .element(dialog.getByText(/restrictions are not confirmed/))
          .not.toBeVisible();
        const after = readBox();
        expect(after[0]).toBeCloseTo(before[0], 0);
        expect(after[1]).toBeCloseTo(before[1], 0);
        const lastLine =
          step === "review"
            ? dialog.getByText(/Delivery is off/)
            : dialog.getByLabelText(/Message/);
        dialog.element().scrollTop = dialog.element().scrollHeight;
        expect(
          lastLine.element().getBoundingClientRect().bottom,
        ).toBeLessThanOrEqual(action.element().getBoundingClientRect().top);
      });

      it("keeps its height and buttons in place when the prospect status comes last", async () => {
        const prospect = defer();
        const { dialog, readBox, eligibility } = await openDraft(
          prospect.isReleased,
        );
        const before = readBox();

        eligibility.release();
        await expect
          .element(dialog.getByText(/there is a legal restriction/))
          .toBeVisible();
        const between = readBox();
        prospect.release();

        await expect
          .element(dialog.getByText(/restrictions are not confirmed/))
          .not.toBeVisible();
        const after = readBox();
        for (const box of [between, after]) {
          expect(box[0]).toBeCloseTo(before[0], 0);
          expect(box[1]).toBeCloseTo(before[1], 0);
        }
      });
    },
  );

  it("picks up an inbox that was connected in another tab, and keeps the text", async () => {
    const { compose, dialog } = await openContact(desktop);
    await compose.click();
    await dialog.getByLabelText(/Message/).fill(BODY);
    await expect
      .element(dialog.getByRole("link", { name: "Connect Google" }))
      .toHaveAttribute("target", "_blank");

    sendingInbox = INBOX;
    refetchOnFocus();

    await expect.element(dialog.getByText(INBOX.account_email)).toBeVisible();
    await expect.element(dialog.getByLabelText(/Message/)).toHaveValue(BODY);
  });

  it("does not save before the sending inbox is known", async () => {
    sendingInbox = INBOX;
    const inbox = defer();
    serve.mockImplementation(async (path, body) => {
      if (path === "rpc/get_campaign_sending") await inbox.isReleased;
      return servePostgrest(path, body);
    });
    const { compose, dialog, review, save, card } = await openContact(desktop);
    await compose.click();
    await dialog.getByLabelText(/Subject/).fill(SUBJECT);
    await dialog.getByLabelText(/Message/).fill(BODY);
    await review.click();
    await expect.element(save).toBeDisabled();

    inbox.release();

    await expect.element(save).toBeEnabled();
    await save.click();
    await expect.element(card(1)).toBeVisible();
    expect(senders).toEqual([INBOX.account_id]);
  });

  it("still saves when the sending inbox could not be checked", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    serve.mockImplementation(async (path, body) =>
      path === "rpc/get_campaign_sending"
        ? Response.json({ message: "synthetic failure" }, { status: 400 })
        : servePostgrest(path, body),
    );
    const { compose, dialog, review, save, card } = await openContact(desktop);
    await compose.click();
    await dialog.getByLabelText(/Subject/).fill(SUBJECT);
    await dialog.getByLabelText(/Message/).fill(BODY);
    await review.click();

    await expect
      .element(dialog.getByText(/inbox could not be checked/))
      .toBeVisible();
    await save.click();

    await expect.element(card(1)).toBeVisible();
    expect(senders).toEqual([null]);
  });

  it("says that a teammate's draft keeps its inbox when the editor has none", async () => {
    revisions = [[buildRecipient()]];
    senders = [TEAMMATE_INBOX_ID];
    const { screen, openCard, dialog, review, save, card } =
      await openContact(desktop);
    await openCard(1);
    await screen.getByRole("button", { name: "Edit draft v1" }).click();
    await dialog.getByLabelText(/Message/).fill("Edited text");
    await review.click();

    await expect
      .element(dialog.getByText(/keeps the inbox of its last version/))
      .toBeVisible();
    await save.click();

    await expect.element(card(2)).toBeVisible();
    expect(senders).toEqual([TEAMMATE_INBOX_ID, TEAMMATE_INBOX_ID]);
  });

  it("refuses to review a draft without text", async () => {
    const { compose, dialog, review } = await openContact(desktop);
    await compose.click();
    await dialog.getByLabelText(/Subject/).fill("   ");

    await review.click();

    await expect.element(dialog.getByText("Required").first()).toBeVisible();
    await expect
      .element(dialog.getByText("Review exact draft"))
      .not.toBeInTheDocument();
  });

  it("composes a text message without a subject from the keyboard", async () => {
    views = { ...views, contact_outreach_eligibility: [directPhone] };
    sendingInbox = INBOX;
    const { compose, dialog, review, save, openCard } =
      await openContact(desktop);
    await expect.element(compose).toBeEnabled();
    (compose.element() as HTMLElement).focus();

    await userEvent.keyboard("{Enter}");
    await dialog.getByLabelText(/Message/).fill("Short text");
    await expect
      .element(dialog.getByLabelText(/Subject/))
      .not.toBeInTheDocument();
    await expect
      .element(dialog.getByText("From", { exact: true }))
      .not.toBeInTheDocument();
    (review.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(save).toBeVisible();
    await expect
      .element(dialog.getByText("From", { exact: true }))
      .not.toBeInTheDocument();
    (save.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");

    const draft = await openCard(1);
    await expect
      .element(draft.getByRole("button", { name: "Text message Version 1" }))
      .toBeVisible();
    await expect.element(draft).toMatchTextContent(PHONE);
    expect(revisions).toEqual([
      [
        buildRecipient({
          recipient_address: PHONE,
          subject: null,
          body: "Short text",
        }),
      ],
    ]);
    expect(senders).toEqual([null]);
  });

  it("keeps the other people on a shared draft when one text is edited", async () => {
    const blake = buildRecipient({
      contact_id: BLAKE,
      recipient_address: "blake@example.invalid",
      body: "Text for Blake",
    });
    revisions = [[buildRecipient(), blake]];
    const { screen, dialog, review, save, card, openCard } =
      await openContact(desktop);
    await expect
      .element(await openCard(1))
      .toMatchTextContent("1 other person is on this draft.");

    await screen.getByRole("button", { name: "Edit draft v1" }).click();
    await dialog.getByLabelText(/Message/).fill("Text for Avery");
    await review.click();
    await save.click();

    await expect.element(card(2)).toMatchTextContent("Text for Avery");
    expect(revisions.at(-1)).toEqual([
      buildRecipient({ body: "Text for Avery" }),
      blake,
    ]);
  });

  it("keeps a second composition open when the first save completes", async () => {
    const releaseFirstSave = holdFirstSave();
    const { screen, compose, dialog, review, save } =
      await openContact(desktop);
    await compose.click();
    await dialog.getByLabelText(/Subject/).fill(SUBJECT);
    await dialog.getByLabelText(/Message/).fill("First message");
    await review.click();
    await save.click();
    await userEvent.keyboard("{Escape}");
    await compose.click();
    await dialog.getByLabelText(/Subject/).fill(SUBJECT);
    await dialog.getByLabelText(/Message/).fill("Second message");

    releaseFirstSave();

    await expect
      .element(screen.getByRole("article", { includeHidden: true }))
      .toBeInTheDocument();
    await expect.element(dialog.getByText("Compose draft")).toBeVisible();
    await expect
      .element(dialog.getByLabelText(/Message/))
      .toHaveValue("Second message");
    await review.click();
    await save.click();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(revisions.map(([{ body }]) => body)).toEqual([
      "First message",
      "Second message",
    ]);
  });

  it("starts an empty draft when compose is reopened at once after a save was dismissed", async () => {
    holdFirstSave();
    const { compose, dialog, review, save } = await openContact(desktop);
    await expect.element(compose).toBeEnabled();
    const composeButton = compose.element() as HTMLElement;
    await compose.click();
    await dialog.getByLabelText(/Subject/).fill(SUBJECT);
    await dialog.getByLabelText(/Message/).fill("First message");
    await review.click();
    await save.click();

    await userEvent.keyboard("{Escape}");
    composeButton.click();

    await expect.element(dialog.getByLabelText(/Message/)).toHaveValue("");
  });

  it("keeps the text and waits for another address when the chosen one disappears", async () => {
    const { compose, dialog, review, save } = await openContact(desktop);
    const missing = /This address is no longer available/;
    await compose.click();
    await dialog.getByLabelText(/Subject/).fill(SUBJECT);
    await dialog.getByLabelText(/Message/).fill(BODY);

    views = { ...views, contact_outreach_eligibility: [] };
    refetchOnFocus();

    await expect.element(dialog.getByRole("alert")).toMatchTextContent(missing);
    await expect.element(dialog.getByLabelText(/Subject/)).toHaveValue(SUBJECT);
    await expect.element(dialog.getByLabelText(/Message/)).toHaveValue(BODY);
    await expect
      .element(dialog.getByRole("combobox"))
      .toMatchTextContent(`${EMAIL} (Direct)`);
    await expect.element(review).toBeDisabled();

    views = {
      ...views,
      contact_outreach_eligibility: [{ ...directEmail, value: OFFICE }],
    };
    refetchOnFocus();
    await dialog.getByRole("combobox").click();
    await browserPage
      .getByRole("option", { name: `${OFFICE} (Direct)` })
      .click();

    await expect.element(dialog.getByText(missing)).not.toBeInTheDocument();
    await review.click();
    await save.click();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(revisions).toEqual([
      [buildRecipient({ recipient_address: OFFICE })],
    ]);
  });

  it("does not save to an address that disappears during the review", async () => {
    const { compose, dialog, review, save } = await openContact(desktop);
    await compose.click();
    await dialog.getByLabelText(/Subject/).fill(SUBJECT);
    await dialog.getByLabelText(/Message/).fill(BODY);
    await review.click();
    await expect.element(save).toBeEnabled();

    views = { ...views, contact_outreach_eligibility: [] };
    refetchOnFocus();

    await expect
      .element(dialog.getByRole("alert"))
      .toMatchTextContent(/This address is no longer available/);
    await expect.element(save).toBeDisabled();
    await dialog.getByRole("button", { name: "Back to editing" }).click();
    await expect.element(dialog.getByLabelText(/Message/)).toHaveValue(BODY);
    expect(writes).toEqual([]);
  });

  it("keeps the text when the address is cleared", async () => {
    const { compose, dialog, review, save } = await openContact(desktop);
    await compose.click();
    await dialog.getByLabelText(/Message/).fill(BODY);

    await dialog.getByRole("button", { name: /clear/i }).click();

    await expect.element(dialog.getByLabelText(/Message/)).toHaveValue(BODY);
    await review.click();
    await expect.element(save).not.toBeInTheDocument();
  });

  it.each([
    ["is only a practice number", { scope: "shared", company_id: HARBOR }, 1],
    ["is still on file", {}, 0],
  ])(
    "checks whether the direct number of a draft %s",
    async (_, channel, warnings) => {
      views = {
        ...views,
        contact_outreach_eligibility: [{ ...directPhone, ...channel }],
      };
      revisions = [
        [buildRecipient({ recipient_address: PHONE, subject: null })],
      ];

      const { screen, card, openCard, dialog } = await openContact(desktop);
      await openCard(1);

      const retired = "Retired or not usable for outreach.";
      await expect.element(card(1)).toMatchTextContent(/Pending approval: a/);
      await expect
        .element(card(1))
        .not.toMatchTextContent(/restrictions are not confirmed/);
      expect(card(1).getByText(retired).elements()).toHaveLength(warnings);
      await screen.getByRole("button", { name: "Edit draft v1" }).click();
      await expect.element(dialog.getByLabelText(/Message/)).toBeVisible();
      expect(dialog.getByText(retired).elements()).toHaveLength(warnings);
    },
  );
});

it("opens a draft in Approvals from its expanded card", async () => {
  revisions = [[buildRecipient()]];
  const { card, openCard } = await openContact(VIEWPORTS[0]);
  const row = card(1).getByRole("button", { name: `${SUBJECT} Version 1` });
  await expect.element(row).toHaveAccessibleDescription("Pending approval");
  await expect.element(card(1)).not.toMatchTextContent(BODY.split("\n")[0]);

  await openCard(1);

  await expect.element(row).toHaveAttribute("aria-expanded", "true");
  await expect
    .element(card(1).getByRole("link", { name: "Open in Approvals" }))
    .toHaveAttribute("href", "/approvals/5");
});

it("counts a new draft in the sidebar as soon as it is saved", async () => {
  const { screen, compose, dialog, review, save } = await openContact({
    ...VIEWPORTS[0],
    layout: Layout,
  });
  const approvals = screen.getByRole("link", { name: /^Approvals/ });
  await expect.element(approvals).toHaveTextContent("Approvals");
  await compose.click();
  await dialog.getByLabelText(/Subject/).fill(SUBJECT);
  await dialog.getByLabelText(/Message/).fill(BODY);
  await review.click();

  await save.click();

  await expect.element(approvals).toHaveTextContent("Approvals1");
});
