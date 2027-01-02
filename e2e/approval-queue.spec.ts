import type { Locator, Page } from "@playwright/test";
import {
  createMember,
  type Member,
  openQueue,
  PASSWORD,
  section,
  unwrap,
} from "./approvals";
import { adminSupabase, expect, test as base } from "./fixtures";
import { connectInbox, removeInbox } from "./syntheticInbox";

const PREPARER = "Taylor Teammate";
const APPROVER = "Avery Approver";
const EMPTY_QUEUE = "No drafts are waiting for approval";

interface Message {
  contact_id: number;
  recipient_address: string;
  subject: string | null;
  body: string;
  channel_scope?: "shared";
  company_id?: number;
}

interface Draft {
  draft_id: number;
  revision_id: number;
  content_hash: string;
  messages: Message[];
}

interface People {
  companyId: number;
  jordan: { id: number; first_name: string };
  morgan: { id: number; first_name: string };
}

interface Scope {
  marker: string;
  taylor: Member;
  avery: Member;
}

const createPeople = async ({ marker, taylor }: Scope): Promise<People> => {
  const company = unwrap(
    await taylor.client
      .from("companies")
      .insert({ name: `Approval Clinic ${marker}`, sales_id: taylor.id })
      .select("id")
      .single(),
  );
  const now = new Date().toISOString();
  const [jordan, morgan] = unwrap(
    await taylor.client
      .from("contacts")
      .insert(
        ["Jordan", "Morgan"].map((first_name) => ({
          first_name,
          last_name: `Prospect-${marker}`,
          company_id: company.id,
          sales_id: taylor.id,
          first_seen: now,
          last_seen: now,
          tags: [],
          email_jsonb: [],
          phone_jsonb: [],
        })),
      )
      .select("id, first_name")
      .order("id"),
  );
  return { companyId: company.id, jordan, morgan };
};

const createDraft = async (
  { taylor }: Scope,
  messages: Message[],
  channel: "email" | "text" = "email",
  author = taylor,
  sender_account_id: string | null = null,
): Promise<Draft> => {
  const draft = unwrap(
    await author.client
      .rpc("create_outreach_draft", {
        p_draft: { channel, recipients: messages, sender_account_id },
      })
      .single<Omit<Draft, "messages">>(),
  );
  return { ...draft, messages };
};

const createDrafts = async (scope: Scope): Promise<Draft[]> => {
  const { jordan, morgan } = await createPeople(scope);
  const write = (
    { id, first_name }: { id: number; first_name: string },
    topic: string,
  ): Message => ({
    contact_id: id,
    recipient_address: `${first_name.toLowerCase()}-${scope.marker}@example.invalid`,
    subject: `${topic} for ${first_name}`,
    body: `Hello ${first_name},\n\nThis is the full synthetic ${topic.toLowerCase()} text.\n\nLast line for ${first_name}.`,
  });
  const drafts: Draft[] = [];
  for (const messages of [
    [write(jordan, "Intro")],
    [write(morgan, "Follow-up")],
    [write(jordan, "Joint update"), write(morgan, "Joint update")],
  ]) {
    drafts.push(await createDraft(scope, messages));
  }
  return drafts;
};

// Drafts cannot be deleted, so resetDb leaves them behind. Each test gets its own
// fixture run instead, and members only see the drafts of their run.
const test = base.extend<{
  scope: Scope;
  connectInboxOf: (member: Member) => string;
  localOnly: void;
}>({
  // eslint-disable-next-line no-empty-pattern
  connectInboxOf: async ({}, cb) => {
    const owners: Member[] = [];
    await cb((member) => {
      owners.push(member);
      return connectInbox(member);
    });
    owners.forEach(removeInbox);
  },
  scope: async ({ createSales }, cb) => {
    const marker = crypto.randomUUID().slice(0, 8);
    // Without a member outside the fixture runs, the app opens on sign-up.
    await createSales({
      first_name: "Bootstrap",
      last_name: "Member",
      email: `bootstrap-${marker}@example.invalid`,
      password: PASSWORD,
    });
    const runId = `approval-queue-${marker}`;
    unwrap(await adminSupabase.from("fixture_runs").insert({ run_id: runId }));
    await cb({
      marker,
      taylor: await createMember(
        runId,
        `taylor-${marker}@example.invalid`,
        PREPARER,
      ),
      avery: await createMember(
        runId,
        `avery-${marker}@example.invalid`,
        APPROVER,
        { crm_role: "approver" },
      ),
    });
  },
  localOnly: [
    async ({ page }, cb) => {
      const refused: string[] = [];
      page.on("request", (request) => {
        const { protocol, hostname, pathname } = new URL(request.url());
        if (!protocol.startsWith("http")) return;
        if (
          !["127.0.0.1", "localhost"].includes(hostname) ||
          pathname.startsWith("/functions/v1/google-delivery")
        ) {
          refused.push(request.url());
        }
      });
      await cb();
      expect(refused).toEqual([]);
    },
    { auto: true },
  ],
});

const reviewHeader = (page: Page) =>
  page.locator('[data-region="review-header"]');

const expectMessage = async (page: Page, { subject, body }: Message) => {
  const text = subject ? `${subject}\n\n${body}` : body;
  await expect
    .poll(async () =>
      (await section(page, "Message").innerText()).endsWith(text),
    )
    .toBe(true);
};

const backButton = (page: Page) =>
  page.getByRole("button", { name: "Back to approvals" });

const draftLink = (page: Page, { draft_id }: Draft) =>
  page.locator(`a[href="#/approvals/${draft_id}"]`);

// The person card in the sidebar is a button that names the approver.
const decisionButtons = (page: Page) =>
  page.getByRole("main").getByRole("button", { name: /approve|reject/i });

const readDecisions = async ({ draft_id }: Draft) =>
  unwrap(
    await adminSupabase
      .from("crm_outreach_approval_decisions")
      .select(
        "revision_id, content_hash, recipient_count, decision, reason, decider_sales_id",
      )
      .eq("draft_id", draft_id),
  );

const countDeliveryAttempts = async (drafts: Draft[]) =>
  unwrap(
    await adminSupabase
      .from("crm_delivery_attempts")
      .select("id")
      .in(
        "draft_id",
        drafts.map(({ draft_id }) => draft_id),
      ),
  ).length;

const openWithKeyboard = async (page: Page, target: Locator) => {
  await expect(target).toBeVisible();
  await expect(async () => {
    await page.keyboard.press("Tab");
    await expect(target).toBeFocused({ timeout: 100 });
  }).toPass({ intervals: [0] });
  await page.keyboard.press("Enter");
};

test.beforeEach(async ({ page, isMobile }) => {
  await page.setViewportSize(
    isMobile ? { width: 390, height: 844 } : { width: 1280, height: 800 },
  );
});

test("approver sees pending drafts with every recipient text", async ({
  page,
  isMobile,
  scope,
}) => {
  test.slow();
  const drafts = await createDrafts(scope);
  await openQueue(page, scope.avery);

  const pending = section(page, "Pending");
  await expect(pending.getByRole("listitem")).toHaveCount(3);
  await expect(section(page, "Decided")).toHaveCount(0);

  for (const draft of drafts) {
    const link = pending.locator(draftLink(page, draft));
    await expect(link).toContainText(
      draft.messages.length === 1 ? "1 recipient:" : "2 recipients:",
    );
    await expect(link).toContainText(`Version 1, prepared by ${PREPARER} at `);

    await openWithKeyboard(page, link);

    await expect(page).toHaveURL(new RegExp(`/#/approvals/${draft.draft_id}$`));
    await expect(
      reviewHeader(page).getByText(
        new RegExp(`^Version 1, prepared by ${PREPARER} at [^.]+$`),
      ),
    ).toBeVisible();
    const rows = section(page, "Recipients").getByRole("listitem");
    if (!isMobile) await expect(rows).toHaveCount(draft.messages.length);
    for (const [index, message] of draft.messages.entries()) {
      if (index > 0) {
        await openWithKeyboard(
          page,
          page.getByRole("button", { name: "Next recipient" }),
        );
      }
      await expect(
        isMobile ? section(page, "Recipient") : rows.nth(index),
      ).toContainText(message.recipient_address);
      await expectMessage(page, message);
    }
    await expect(decisionButtons(page)).toHaveText(
      draft.messages.length === 1
        ? ["Approve", "Reject"]
        : ["Approve all 2 recipients", "Reject all 2 recipients"],
    );

    if (isMobile) {
      await openWithKeyboard(page, backButton(page));
    } else {
      await expect(link).toHaveAttribute("aria-current", "true");
    }
    await expect(pending).toBeVisible();
  }
});

test("approver decides two drafts individually and an exact two-recipient draft together", async ({
  page,
  scope,
}) => {
  test.slow();
  const drafts = await createDrafts(scope);
  const choices = [
    {
      button: "Approve",
      decision: "approved",
      badge: "Approved",
      reason: "Checked the synthetic intro",
      outcome: "You approved version 1. Any edit needs a new decision.",
    },
    {
      button: "Reject",
      decision: "rejected",
      badge: "Rejected",
      reason: "The synthetic follow-up is too early",
      outcome: "You rejected version 1. Any edit needs a new decision.",
    },
    {
      button: "Approve all 2 recipients",
      decision: "approved",
      badge: "Approved",
      reason: "Checked both synthetic texts",
      outcome:
        "You approved version 1 for all 2 recipients. Any edit needs a new decision.",
    },
  ];
  await openQueue(page, scope.avery);

  for (const [
    index,
    { button, decision, reason, outcome },
  ] of choices.entries()) {
    await openWithKeyboard(
      page,
      section(page, "Pending").locator(draftLink(page, drafts[index])),
    );
    for (const [position, message] of drafts[index].messages.entries()) {
      if (position > 0) {
        await page.getByRole("button", { name: "Next recipient" }).click();
      }
      await expectMessage(page, message);
    }
    await page.getByLabel("Reason").fill(reason);
    await openWithKeyboard(
      page,
      page.getByRole("button", { name: button, exact: true }),
    );
    await expect(reviewHeader(page)).toContainText(
      `Version 1 was ${decision} by ${APPROVER} at `,
    );
    await expect(section(page, "Decision")).toHaveText(outcome);
    await expect(decisionButtons(page)).toHaveCount(0);
    await page.goto("/#/approvals");
  }

  for (const [index, { decision, reason }] of choices.entries()) {
    const { revision_id, content_hash, messages } = drafts[index];
    expect(await readDecisions(drafts[index])).toEqual([
      {
        revision_id,
        content_hash,
        recipient_count: messages.length,
        decision,
        reason,
        decider_sales_id: scope.avery.id,
      },
    ]);
  }
  expect(await countDeliveryAttempts(drafts)).toBe(0);

  await page.reload();
  await expect(page.getByText(EMPTY_QUEUE)).toBeVisible();
  for (const [index, { badge, decision, reason }] of choices.entries()) {
    const decided = section(page, "Decided").locator(
      draftLink(page, drafts[index]),
    );
    await expect(decided).toContainText(`${badge} by ${APPROVER}, `);

    await openWithKeyboard(page, decided);
    for (const fact of [
      `Version 1 was ${decision} by ${APPROVER} at `,
      `: "${reason}"`,
    ]) {
      await expect(reviewHeader(page)).toContainText(fact);
    }
    await page.goto("/#/approvals");
  }
});

test("ordinary teammate sees no approval action", async ({ page, scope }) => {
  const [draft] = await createDrafts(scope);
  await openQueue(page, scope.taylor);

  await section(page, "Pending").locator(draftLink(page, draft)).click();

  await expectMessage(page, draft.messages[0]);
  await expect(reviewHeader(page)).not.toContainText(/approved|rejected/);
  await expect(decisionButtons(page)).toHaveCount(0);
  await expect(page.getByLabel("Reason")).toHaveCount(0);
  await expect(section(page, "Decision")).toHaveText(
    "You cannot decide this draft. Only a designated approver who did not prepare it can.",
  );
  const { error } = await scope.taylor.client.rpc("decide_outreach_draft", {
    p_draft_id: draft.draft_id,
    p_revision_id: draft.revision_id,
    p_content_hash: draft.content_hash,
    p_decision: "approved",
  });
  expect(error?.hint).toBe("crm_approval_forbidden");
  expect(await readDecisions(draft)).toEqual([]);
  expect(await countDeliveryAttempts([draft])).toBe(0);
});

test("approver approves their own draft from their own inbox, and the history says so", async ({
  page,
  scope,
  connectInboxOf,
}) => {
  const { jordan } = await createPeople(scope);
  const draft = await createDraft(
    scope,
    [
      {
        contact_id: jordan.id,
        recipient_address: `jordan-${scope.marker}@example.invalid`,
        subject: "Own intro",
        body: "Hello Jordan,\n\nThis is a synthetic text.",
      },
    ],
    "email",
    scope.avery,
    connectInboxOf(scope.avery),
  );
  await openQueue(page, scope.avery);
  await page.goto(`/#/approvals/${draft.draft_id}`);
  await expect(section(page, "Decision")).toContainText(
    "You wrote this draft. You can approve it because it sends from your own inbox.",
  );

  await page.getByRole("button", { name: "Approve", exact: true }).click();

  await expect(section(page, "Decision")).toHaveText(
    "You approved version 1 of your own draft. Any edit needs a new decision.",
  );
  await page.reload();
  await expect(reviewHeader(page)).toContainText(
    "You approved your own draft (version 1) at ",
  );
  const decisions = unwrap(
    await adminSupabase
      .from("crm_outreach_approval_decisions")
      .select("decision, decider_sales_id, is_self_approval")
      .eq("draft_id", draft.draft_id),
  );
  expect(decisions).toEqual([
    {
      decision: "approved",
      decider_sales_id: scope.avery.id,
      is_self_approval: true,
    },
  ]);
  expect(await countDeliveryAttempts([draft])).toBe(0);
});

test("approver cannot decide their own draft that sends from another inbox", async ({
  page,
  scope,
  connectInboxOf,
}) => {
  const { jordan } = await createPeople(scope);
  const draft = await createDraft(
    scope,
    [
      {
        contact_id: jordan.id,
        recipient_address: `jordan-${scope.marker}@example.invalid`,
        subject: "Own intro",
        body: "Hello Jordan,\n\nThis is a synthetic text.",
      },
    ],
    "email",
    scope.avery,
    connectInboxOf(scope.taylor),
  );
  await openQueue(page, scope.avery);
  await page.goto(`/#/approvals/${draft.draft_id}`);

  await expect(section(page, "Decision")).toHaveText(
    "You wrote this draft, and it does not send from your own connected inbox. Another approver must decide.",
  );
  await expect(decisionButtons(page)).toHaveCount(0);
  const { error } = await scope.avery.client.rpc("decide_outreach_draft", {
    p_draft_id: draft.draft_id,
    p_revision_id: draft.revision_id,
    p_content_hash: draft.content_hash,
    p_decision: "approved",
  });
  expect(error?.hint).toBe("crm_approval_forbidden");
  expect(await readDecisions(draft)).toEqual([]);
});

test("stale approval is refused with no decision and no delivery", async ({
  page,
  scope,
}) => {
  const [draft] = await createDrafts(scope);
  const [message] = draft.messages;
  const revisedBody = "This is the second synthetic version.";
  await openQueue(page, scope.avery);
  await section(page, "Pending").locator(draftLink(page, draft)).click();
  await expectMessage(page, message);
  unwrap(
    await scope.taylor.client.rpc("revise_outreach_draft", {
      p_draft_id: draft.draft_id,
      p_expected_revision_id: draft.revision_id,
      p_recipients: [{ ...message, body: revisedBody }],
    }),
  );

  await page.getByRole("button", { name: "Approve", exact: true }).click();

  const alert = page.getByRole("alert");
  await expect(alert).toContainText(
    "This draft changed after you opened it. Nothing was approved or sent.",
  );
  await expect(alert).toBeFocused();
  await expectMessage(page, message);
  await expect(decisionButtons(page)).toHaveCount(0);
  expect(await readDecisions(draft)).toEqual([]);

  await page.getByRole("button", { name: "Load the new version" }).click();
  await expectMessage(page, { ...message, body: revisedBody });
  await expect(reviewHeader(page)).toContainText("Version 2, prepared by ");
  await expect(alert).toHaveCount(0);
  await expect(decisionButtons(page)).toHaveText(["Approve", "Reject"]);
  expect(await readDecisions(draft)).toEqual([]);
  expect(await countDeliveryAttempts([draft])).toBe(0);
  const revisions = unwrap(
    await adminSupabase
      .from("crm_outreach_draft_revisions")
      .select("revision_number, actor_sales_id")
      .eq("draft_id", draft.draft_id)
      .order("revision_number"),
  );
  expect(revisions).toEqual([
    { revision_number: 1, actor_sales_id: scope.taylor.id },
    { revision_number: 2, actor_sales_id: scope.taylor.id },
  ]);
});

test("keyboard steps through every recipient and message", async ({
  page,
  isMobile,
  scope,
}) => {
  const { companyId, jordan, morgan } = await createPeople(scope);
  const officeAddress = `${"front-desk.".repeat(4)}${scope.marker}@${"northern-region.".repeat(6)}example.invalid`;
  const messages: Message[] = [
    {
      contact_id: jordan.id,
      recipient_address: `jordan-${scope.marker}@example.invalid`,
      subject: "Intro for Jordan",
      body: "Hello Jordan,\n\nThe first synthetic text.",
    },
    {
      contact_id: morgan.id,
      recipient_address: officeAddress,
      subject: "Intro for Morgan",
      body: "Hello Morgan,\n\nThe second synthetic text.",
      channel_scope: "shared",
      company_id: companyId,
    },
  ];
  const draft = await createDraft(scope, messages);
  await openQueue(page, scope.avery);
  await page.goto(`/#/approvals/${draft.draft_id}`);

  const rows = section(page, "Recipients").getByRole("listitem");
  const recipient = (position: number) =>
    isMobile ? section(page, "Recipient") : rows.nth(position);
  const expectShown = async (position: number) => {
    await expect(
      section(page, isMobile ? "Recipient" : "Message"),
    ).toContainText(`${position + 1} of 2`);
    await expectMessage(page, messages[position]);
  };
  const next = page.getByRole("button", { name: "Next recipient" });
  const previous = page.getByRole("button", { name: "Previous recipient" });
  await expectShown(0);
  await expect(recipient(0)).toContainText("Direct");

  await openWithKeyboard(page, next);
  await expectShown(1);
  await expect(recipient(1)).toContainText("Shared office");
  for (const text of [`Morgan Prospect-${scope.marker}`, officeAddress]) {
    const cell = recipient(1).getByText(text, { exact: true });
    await expect(cell).toBeVisible();
    await expect(cell).toHaveCSS("text-overflow", "clip");
    expect(
      await cell.evaluate(
        ({ scrollWidth, clientWidth }) => scrollWidth <= clientWidth,
      ),
    ).toBe(true);
  }
  await page.keyboard.press("Shift+Tab");
  await expect(previous).toBeFocused();
  for (const position of [0, 1]) {
    await page.keyboard.press("Enter");
    await expectShown(position);
  }
  await page.keyboard.press("Tab");
  await expect(next).toBeFocused();
  await page.keyboard.press("Enter");
  await expectShown(0);
});

test("earlier decisions open from Show history, newest first", async ({
  page,
  isMobile,
  scope,
}) => {
  const { jordan } = await createPeople(scope);
  const write = (body: string): Message => ({
    contact_id: jordan.id,
    recipient_address: `jordan-${scope.marker}@example.invalid`,
    subject: "Intro for Jordan",
    body,
  });
  let draft = await createDraft(scope, [write("First synthetic text.")]);
  for (const [reason, nextBody] of [
    ["Shorten the opening.", "Second synthetic text."],
    ["Too early", "Third synthetic text."],
  ]) {
    unwrap(
      await scope.avery.client.rpc("decide_outreach_draft", {
        p_draft_id: draft.draft_id,
        p_revision_id: draft.revision_id,
        p_content_hash: draft.content_hash,
        p_decision: "rejected",
        p_reason: reason,
      }),
    );
    const messages = [write(nextBody)];
    const revision = unwrap(
      await scope.taylor.client
        .rpc("revise_outreach_draft", {
          p_draft_id: draft.draft_id,
          p_expected_revision_id: draft.revision_id,
          p_recipients: messages,
        })
        .single<Omit<Draft, "messages">>(),
    );
    draft = { ...revision, messages };
  }
  await openQueue(page, scope.avery);
  await page.goto(`/#/approvals/${draft.draft_id}`);
  await expect(reviewHeader(page)).toContainText(
    isMobile
      ? /Version 3, prepared by /
      : /Version 3, prepared by .+\. Version 2 was rejected at .+: "Too early"/,
  );
  await expect(reviewHeader(page)).not.toContainText("Version 1");

  await openWithKeyboard(
    page,
    page.getByRole("button", { name: "Show history" }),
  );

  await expect(
    page.getByRole("list", { name: "Decision history" }).getByRole("listitem"),
  ).toHaveText([
    new RegExp(`^Version 2 was rejected by ${APPROVER} at .+: "Too early"$`),
    new RegExp(
      `^Version 1 was rejected by ${APPROVER} at .+: "Shorten the opening\\."$`,
    ),
  ]);
  await expect(
    page.getByRole("button", { name: "Hide history" }),
  ).toBeVisible();
});

test("text message is named in the header and has no subject", async ({
  page,
  isMobile,
  scope,
}) => {
  const { jordan } = await createPeople(scope);
  const message: Message = {
    contact_id: jordan.id,
    recipient_address: "(555) 010-0151",
    subject: null,
    body: "Hello Jordan,\n\nThis is a synthetic text.",
  };
  const draft = await createDraft(scope, [message], "text");
  await openQueue(page, scope.avery);
  await page.goto(`/#/approvals/${draft.draft_id}`);

  await expect(
    section(page, isMobile ? "Recipient" : "Recipients"),
  ).toContainText(message.recipient_address);
  await expect(
    reviewHeader(page).getByRole("heading", { name: "Text message" }),
  ).toBeVisible();
  await expect(reviewHeader(page).locator("svg.lucide-phone")).toHaveCount(
    isMobile ? 0 : 1,
  );
  await expect(reviewHeader(page).locator("svg.lucide-mail")).toHaveCount(0);
  await expect
    .poll(() => section(page, "Message").innerText())
    .toMatch(
      isMobile
        ? /^Hello Jordan,\n\nThis is a synthetic text\.$/
        : /^Message to Jordan Prospect-\w+\s+Hello Jordan,\n\nThis is a synthetic text\.$/,
    );
});

test("empty queue shows the no-drafts state", async ({ page, scope }) => {
  await openQueue(page, scope.avery);

  await expect(page.getByText(EMPTY_QUEUE)).toBeVisible();
  await expect(section(page, "Decided")).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("a queue that cannot be loaded offers a retry", async ({
  page,
  isMobile,
  scope,
}) => {
  const [draft] = await createDrafts(scope);
  const queueRequests = "**/rest/v1/crm_outreach_approval_state?*";
  await page.route(queueRequests, (route) =>
    route.fulfill({ status: 403, json: { message: "blocked" } }),
  );
  await openQueue(page, scope.avery);
  await expect(page.getByRole("alert")).toContainText(
    "Approvals could not be loaded.",
  );
  await page.unroute(queueRequests);

  await page.getByRole("button", { name: "Retry" }).click();

  await expect(draftLink(page, draft)).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(section(page, "Recipients")).toHaveCount(isMobile ? 0 : 1);
});

test("going back returns to the queue at the same place", async ({
  page,
  isMobile,
  scope,
}) => {
  test.skip(!isMobile, "The desktop queue stays beside the draft.");
  const { jordan } = await createPeople(scope);
  const drafts: Draft[] = [];
  for (let index = 0; index < 12; index += 1) {
    drafts.push(
      await createDraft(scope, [
        {
          contact_id: jordan.id,
          recipient_address: `jordan-${scope.marker}@example.invalid`,
          subject: `Intro ${index}`,
          body: "Hello Jordan,\n\nThis is a synthetic text.",
        },
      ]),
    );
  }
  await openQueue(page, scope.avery);
  const oldest = draftLink(page, drafts[0]);
  await oldest.scrollIntoViewIfNeeded();
  const readScroll = () => page.evaluate(() => window.scrollY);
  const scrollBefore = await readScroll();
  expect(scrollBefore).toBeGreaterThan(0);

  await oldest.press("Enter");
  await expectMessage(page, drafts[0].messages[0]);
  await backButton(page).click();

  await expect(oldest).toBeInViewport();
  await expect.poll(readScroll).toBe(scrollBefore);
});

test.describe("queue beside the open draft", () => {
  test.skip(({ isMobile }) => isMobile, "Phones show one screen at a time.");

  test("opens the first pending draft and keeps it open once decided", async ({
    page,
    scope,
  }) => {
    const [intro, , newest] = await createDrafts(scope);
    const pending = section(page, "Pending");
    const decided = section(page, "Decided");

    await openQueue(page, scope.avery);

    await expect(page).toHaveURL(
      new RegExp(`/#/approvals/${newest.draft_id}$`),
    );
    const newestPending = pending.locator(draftLink(page, newest));
    await expect(newestPending).toHaveAttribute("aria-current", "true");
    await expectMessage(page, newest.messages[0]);

    await page
      .getByRole("button", { name: "Approve all 2 recipients" })
      .click();

    await expect(decided.locator(draftLink(page, newest))).toHaveAttribute(
      "aria-current",
      "true",
    );
    await expect(newestPending).toHaveCount(0);
    await expect(page).toHaveURL(
      new RegExp(`/#/approvals/${newest.draft_id}$`),
    );
    await expectMessage(page, newest.messages[0]);

    await page.goto(`/#/approvals/${intro.draft_id}`);
    await expect(pending.locator(draftLink(page, intro))).toHaveAttribute(
      "aria-current",
      "true",
    );
    await expectMessage(page, intro.messages[0]);
  });

  test("has the designed column widths and never scrolls sideways", async ({
    page,
    scope,
  }) => {
    await createDrafts(scope);
    await page.setViewportSize({ width: 1440, height: 1220 });
    await openQueue(page, scope.avery);
    await expect(
      page.getByText(
        "Read every recipient and the exact message before you decide.",
      ),
    ).toBeVisible();
    await expect(section(page, "Recipients")).toBeVisible();

    const widthOf = async (locator: Locator) =>
      (await locator.boundingBox())!.width;
    expect(await widthOf(page.locator('[data-region="queue"]'))).toBeCloseTo(
      394.8,
      0,
    );
    expect(await widthOf(section(page, "Draft review"))).toBeCloseTo(724.6, 0);

    for (const width of [320, 768, 1024, 1440, 1920]) {
      await page.setViewportSize({ width, height: 1220 });
      await expect(
        section(page, width < 768 ? "Recipient" : "Recipients"),
      ).toBeVisible();
      await expect
        .poll(() =>
          page.evaluate(
            () => document.documentElement.scrollWidth - window.innerWidth,
          ),
        )
        .toBeLessThanOrEqual(0);
    }
  });
});
