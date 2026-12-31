import type { I18nProvider } from "ra-core";
import type { ReactNode } from "react";
import { render } from "vitest-browser-react";
import { commands, page, userEvent, type Locator } from "vitest/browser";

import { useIsMobile } from "@/hooks/use-mobile";
import { StoryWrapper } from "@/test/StoryWrapper";
import { Layout } from "../layout/Layout";
import { i18nProvider } from "../providers/commons/i18nProvider";
import type { DecisionErrorKey } from "../providers/supabase/approval-queue";

interface Member {
  userId: string;
  fullName: string;
  app_metadata: { crm_role?: string };
}

interface Draft {
  draft_id: number;
  revision_id: number;
  content_hash: string;
}

const session = vi.hoisted(() => {
  window._atomicCrmConfig = {
    supabaseUrl: "http://crm.invalid",
    supabasePublishableKey: "test-key",
  };
  return {
    member: null as Member | null,
    isServerDown: false,
    openRequests: 0,
    decisionGate: null as Promise<void> | null,
  };
});
vi.mock("../providers/supabase/supabase", async () => {
  const { createClient } = await import("@supabase/supabase-js");
  const client = createClient("http://crm.invalid", "test-key", {
    auth: { persistSession: false },
    global: {
      fetch: async (input, init) => {
        if (session.isServerDown) return new Response(null, { status: 403 });
        const { pathname, search } = new URL(String(input));
        if (pathname.endsWith("/rpc/decide_outreach_draft")) {
          await session.decisionGate;
        }
        session.openRequests += 1;
        const { status, body } = await commands
          .requestCrm(
            session.member!.userId,
            `${pathname}${search}`,
            init?.body ? String(init.body) : null,
          )
          .finally(() => {
            // One read of the queue sends several requests in a row.
            setTimeout(() => (session.openRequests -= 1), 50);
          });
        if (init?.method === "HEAD") {
          const headers = {
            "Content-Range": `*/${(body as unknown[]).length}`,
          };
          return new Response(null, { status, headers });
        }
        return Response.json(body, { status });
      },
    },
  });
  client.auth.getSession = async () =>
    ({ data: { session: { user: session.member } }, error: null }) as never;
  return { getSupabaseClient: () => client };
});

const TAYLOR: Member = {
  userId: "00000000-0000-4000-8000-000000003821",
  fullName: "Taylor Teammate",
  app_metadata: {},
};
const AVERY: Member = {
  userId: "00000000-0000-4000-8000-000000003822",
  fullName: "Avery Approver",
  app_metadata: { crm_role: "approver" },
};
const JORDAN = 3821;
const MORGAN = 3822;
const CASEY = 3823;

const DATABASE_START_MS = 120_000;

const VIEWPORTS = [
  { surface: "desktop", width: 1280, height: 800 },
  { surface: "mobile", width: 390, height: 844 },
];

const write = (contact_id: number, subject: string) => ({
  contact_id,
  recipient_address: `prospect-${contact_id}@example.invalid`,
  subject,
  body: `Hello,\n\nFull synthetic ${subject} text for ${contact_id}.`,
});
type Message = ReturnType<typeof write>;

const callAs = ({ userId }: Member, name: string, args: object) =>
  commands.requestCrm(userId, `/rest/v1/rpc/${name}`, JSON.stringify(args));

const prepare = async (recipients: Message[]): Promise<Draft> => {
  const { status, body } = await callAs(TAYLOR, "create_outreach_draft", {
    p_draft: { channel: "email", recipients },
  });
  expect(status).toBe(200);
  const [{ draft_id, revision_id, content_hash }] = body as Draft[];
  return { draft_id, revision_id, content_hash };
};

const approve = ({ draft_id, revision_id, content_hash }: Draft) =>
  callAs(AVERY, "decide_outreach_draft", {
    p_draft_id: draft_id,
    p_revision_id: revision_id,
    p_content_hash: content_hash,
    p_decision: "approved",
  });

const readDecisions = () =>
  commands.readSavedRows(`
    select decision.draft_id, revision_id, content_hash, recipient_count, decision, reason,
      sale.first_name as decider
    from public.crm_outreach_approval_decisions as decision
    join public.sales as sale on sale.id = decider_sales_id
    order by decision.draft_id`);

const readDeliveryAttempts = () =>
  commands.readSavedRows("select id from public.crm_delivery_attempts");

// The mobile shell needs a data router, which StoryWrapper does not provide.
const DesktopShell = ({ children }: { children: ReactNode }) =>
  useIsMobile() ? children : <Layout>{children}</Layout>;

const openAs = (member: Member, path: string, i18nProvider?: I18nProvider) => {
  const { userId, fullName, app_metadata } = member;
  session.member = member;
  return render(
    <StoryWrapper
      initialEntries={[path]}
      layout={DesktopShell}
      authProvider={{
        getIdentity: async () => ({
          id: userId,
          fullName,
          crmRole: app_metadata.crm_role,
        }),
      }}
      i18nProvider={i18nProvider}
    >
      <div />
    </StoryWrapper>,
  );
};

const region = (name: string) =>
  page.getByRole("main").getByRole("region", { name, exact: true });
const button = (name: string) =>
  page.getByRole("button", { name, exact: true });
// The person card in the sidebar is a button that names the approver.
const decisionButtons = () =>
  page.getByRole("main").getByRole("button", { name: /approve|reject/i });

const waitForRequests = () => expect.poll(() => session.openRequests).toBe(0);

const expectText = (container: Locator, text: string) =>
  expect
    .element(container)
    .toMatchTextContent(text, { normalizeWhitespace: false });

const approvalsLink = () =>
  page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: /^Approvals/ });

beforeEach(async () => {
  session.isServerDown = false;
  session.decisionGate = null;
  await commands.resetApprovals();
}, DATABASE_START_MS);

describe.each(VIEWPORTS)("Approvals on $surface", ({ width, height }) => {
  beforeEach(async () => {
    await page.viewport(width, height);
  });

  it("saves each decision for the exact texts shown and lists it after a reload", async () => {
    const choices = [
      {
        messages: [write(JORDAN, "Intro")],
        action: "Approve",
        decision: "approved",
        badge: "Approved",
        reason: "Checked the synthetic intro",
      },
      {
        messages: [write(MORGAN, "Follow-up")],
        action: "Reject",
        decision: "rejected",
        badge: "Rejected",
        reason: "The synthetic follow-up is too early",
      },
      {
        messages: [write(JORDAN, "Update"), write(MORGAN, "Update")],
        action: "Approve all 2 recipients",
        decision: "approved",
        badge: "Approved",
        reason: "Checked both synthetic texts",
      },
    ];
    const saved = [];

    for (const { messages, action, badge, reason, decision } of choices) {
      const draft = await prepare(messages);
      const screen = await openAs(AVERY, "/approvals");
      await region("Pending").getByRole("link").click();
      for (const { body, recipient_address } of messages) {
        await expectText(region("Recipients"), recipient_address);
        await expectText(region("Recipients"), body);
      }
      await userEvent.fill(page.getByLabelText("Reason (optional)"), reason);
      await button(action).click();
      await expectText(region("Decision history"), badge);
      await expect.element(decisionButtons()).not.toBeInTheDocument();
      await screen.unmount();
      saved.push({
        ...draft,
        recipient_count: messages.length,
        decision,
        reason,
        decider: "Avery",
      });
    }

    expect(await readDecisions()).toEqual(saved);
    expect(await readDeliveryAttempts()).toEqual([]);
    await openAs(AVERY, "/approvals");
    await expect
      .element(page.getByText("No drafts are waiting for approval"))
      .toBeVisible();
    for (const { messages, badge } of choices) {
      const decided = region("Decided")
        .getByRole("link")
        .filter({ hasText: messages[0].subject });
      await expectText(decided, `${badge} by Avery Approver, `);
    }
    const { messages, badge, reason } = choices[0];
    await region("Decided")
      .getByRole("link")
      .filter({ hasText: messages[0].subject })
      .click();
    for (const fact of [
      badge,
      "Version 1",
      "Decided by Avery Approver",
      reason,
    ]) {
      await expectText(region("Decision history"), fact);
    }
  });

  it("refuses a stale approval without saving a decision or delivering", async () => {
    const message = write(JORDAN, "Intro");
    const revisedBody = "This is the second synthetic version.";
    const { draft_id, revision_id } = await prepare([message]);
    await openAs(AVERY, `/approvals/${draft_id}`);
    await expect.element(button("Approve")).toBeVisible();
    const revised = await callAs(TAYLOR, "revise_outreach_draft", {
      p_draft_id: draft_id,
      p_expected_revision_id: revision_id,
      p_recipients: [{ ...message, body: revisedBody }],
    });
    expect(revised.status).toBe(200);

    await button("Approve").click();

    const alert = page.getByRole("alert");
    await expectText(
      alert,
      "This draft changed after you opened it. Nothing was approved or sent.",
    );
    await expect.element(alert).toHaveFocus();
    await expectText(region("Recipients"), message.body);
    await expect.element(decisionButtons()).not.toBeInTheDocument();
    expect(await readDecisions()).toEqual([]);

    await button("Load the new version").click();
    await expectText(region("Recipients"), revisedBody);
    await expect.element(button("Approve")).toBeVisible();
    expect(await readDecisions()).toEqual([]);
    expect(await readDeliveryAttempts()).toEqual([]);
  });

  it.each([
    {
      batch: "a single draft",
      messages: [write(MORGAN, "Intro")],
      approveName: "Approve",
      rejectName: "Reject",
    },
    {
      batch: "a batch with one such recipient",
      messages: [write(JORDAN, "Update"), write(MORGAN, "Update")],
      approveName: "Approve all 2 recipients",
      rejectName: "Reject all 2 recipients",
    },
  ])(
    "refuses to approve a do-not-contact recipient but saves a rejection: $batch",
    async ({ messages, approveName, rejectName }) => {
      const draft = await prepare(messages);
      await commands.restrictContact(MORGAN, "requested");

      const refusal = await approve(draft);

      expect(refusal).toMatchObject({
        status: 403,
        body: {
          message:
            "cannot approve an outreach draft for a do-not-contact recipient",
          hint: "crm_approval_recipient_restricted",
        },
      });
      expect(await readDecisions()).toEqual([]);

      await openAs(AVERY, `/approvals/${draft.draft_id}`);
      const restricted = region("Recipients")
        .getByRole("listitem")
        .filter({ hasText: "Do not contact" });
      await expectText(
        restricted,
        "Do not contact: this person asked not to be contacted.",
      );
      await expectText(restricted, "Morgan Prospect");
      await expect.element(button(approveName)).toBeDisabled();
      await expect
        .element(button(approveName))
        .toHaveAccessibleDescription(
          "This draft cannot be approved because it has a do-not-contact recipient. You can still reject it.",
        );
      await userEvent.fill(
        page.getByLabelText("Reason (optional)"),
        "Asked not to be contacted",
      );
      await button(rejectName).click();

      await expectText(region("Decision history"), "Rejected");
      expect(await readDecisions()).toEqual([
        {
          ...draft,
          recipient_count: messages.length,
          decision: "rejected",
          reason: "Asked not to be contacted",
          decider: "Avery",
        },
      ]);
    },
  );

  it("refuses an approval when the recipient was restricted after the page opened", async () => {
    const { draft_id } = await prepare([write(MORGAN, "Intro")]);
    await openAs(AVERY, `/approvals/${draft_id}`);
    await expect.element(button("Approve")).toBeEnabled();
    await commands.restrictContact(MORGAN, "legal");

    await button("Approve").click();

    const alert = page.getByRole("alert");
    await expectText(
      alert,
      "A recipient is now marked do not contact. Nothing was approved or sent.",
    );
    await expect.element(alert).toHaveFocus();
    await expect.element(decisionButtons()).not.toBeInTheDocument();
    expect(await readDecisions()).toEqual([]);

    await button("Reload the draft").click();
    await expectText(
      region("Recipients"),
      "Do not contact: there is a legal restriction.",
    );
    await expect.element(button("Approve")).toBeDisabled();
    await expect.element(button("Reject")).toBeEnabled();
    expect(await readDecisions()).toEqual([]);
  });

  it("approves an unrestricted recipient while another contact is do-not-contact", async () => {
    const { draft_id } = await prepare([write(JORDAN, "Intro")]);
    await commands.restrictContact(MORGAN, "requested");
    await openAs(AVERY, `/approvals/${draft_id}`);

    await button("Approve").click();

    await expectText(region("Decision history"), "Approved");
    expect(await readDecisions()).toMatchObject([
      { draft_id, decision: "approved" },
    ]);
  });

  it("gives an ordinary teammate no approval action on the page or the server", async () => {
    const message = write(JORDAN, "Intro");
    const { draft_id, revision_id, content_hash } = await prepare([message]);

    await openAs(TAYLOR, `/approvals/${draft_id}`);

    await expectText(region("Recipients"), message.body);
    await expect
      .element(page.getByText("No decisions recorded yet."))
      .toBeVisible();
    await expect.element(decisionButtons()).not.toBeInTheDocument();
    const refusal = await callAs(TAYLOR, "decide_outreach_draft", {
      p_draft_id: draft_id,
      p_revision_id: revision_id,
      p_content_hash: content_hash,
      p_decision: "approved",
    });
    expect(refusal.body).toMatchObject({ hint: "crm_approval_forbidden" });
    expect(await readDecisions()).toEqual([]);
    expect(await readDeliveryAttempts()).toEqual([]);
  });

  it("shows the empty state when no draft exists", async () => {
    await openAs(AVERY, "/approvals");

    await expect
      .element(page.getByText("No drafts are waiting for approval"))
      .toBeVisible();
    await expect.element(region("Decided")).not.toBeInTheDocument();
  });
});

describe("Approvals beside the open draft on desktop", () => {
  const pendingRow = (subject: string) =>
    region("Pending").getByRole("link").filter({ hasText: subject });
  const decidedRow = (subject: string) =>
    region("Decided").getByRole("link").filter({ hasText: subject });
  const expectOpen = (row: Locator) =>
    expect.element(row).toHaveAttribute("aria-current", "true");

  beforeEach(async () => {
    await page.viewport(1280, 800);
  });

  it("opens the first pending draft beside the queue", async () => {
    await prepare([write(JORDAN, "Intro")]);
    await prepare([write(MORGAN, "Follow-up")]);

    await openAs(AVERY, "/approvals");

    await expect
      .element(page.getByRole("heading", { level: 1, name: "Approvals" }))
      .toBeVisible();
    await expect
      .element(
        page.getByText(
          "Read every recipient and the exact message before you decide.",
        ),
      )
      .toBeVisible();
    await expectText(region("Recipients"), write(MORGAN, "Follow-up").body);
    await expectOpen(pendingRow("Follow-up"));
    await expect
      .element(pendingRow("Intro"))
      .not.toHaveAttribute("aria-current");
    await expect
      .element(region("Pending").getByRole("heading"))
      .toHaveTextContent("Pending 2");
    await expectText(
      pendingRow("Intro"),
      `1 recipient: prospect-${JORDAN}@example.invalid`,
    );
    await expectText(
      pendingRow("Intro"),
      "Version 1, prepared by Taylor Teammate at ",
    );
  });

  it("opens a draft by its address beside the queue", async () => {
    const { draft_id } = await prepare([write(JORDAN, "Intro")]);
    await prepare([write(MORGAN, "Follow-up")]);

    await openAs(AVERY, `/approvals/${draft_id}`);

    await expectText(region("Recipients"), write(JORDAN, "Intro").body);
    await expectOpen(pendingRow("Intro"));
    await expect.element(pendingRow("Follow-up")).toBeVisible();
  });

  it("keeps the decided draft open and moves it to Decided", async () => {
    await prepare([write(JORDAN, "Intro")]);
    await prepare([write(MORGAN, "Follow-up")]);
    await openAs(AVERY, "/approvals");
    await expectOpen(pendingRow("Follow-up"));

    await button("Approve").click();

    await expectOpen(decidedRow("Follow-up"));
    await expect.element(pendingRow("Follow-up")).not.toBeInTheDocument();
    await expectText(region("Decision history"), "Approved");
    await expectText(region("Recipients"), write(MORGAN, "Follow-up").body);
    await expect
      .element(pendingRow("Intro"))
      .not.toHaveAttribute("aria-current");
  });

  it("does not reload the next open draft when an earlier decision is saved", async () => {
    const intro = write(JORDAN, "Intro");
    const next = await prepare([intro]);
    await prepare([write(MORGAN, "Follow-up")]);
    let saveDecision = () => {};
    session.decisionGate = new Promise((resolve) => {
      saveDecision = resolve;
    });
    await openAs(AVERY, "/approvals");
    await button("Approve").click();
    await pendingRow("Intro").click();
    await expectText(region("Recipients"), intro.body);
    await callAs(TAYLOR, "revise_outreach_draft", {
      p_draft_id: next.draft_id,
      p_expected_revision_id: next.revision_id,
      p_recipients: [{ ...intro, body: "A second synthetic version." }],
    });

    saveDecision();

    await expect.element(decidedRow("Follow-up")).toBeVisible();
    await expectText(pendingRow("Intro"), "Version 2");
    await expectText(region("Recipients"), intro.body);
  });

  it("names two addresses and counts the others", async () => {
    await prepare([
      write(JORDAN, "Update"),
      write(MORGAN, "Update"),
      write(CASEY, "Update"),
    ]);

    await openAs(AVERY, "/approvals");

    await expectText(
      pendingRow("Update"),
      `3 recipients: prospect-${JORDAN}@example.invalid, prospect-${MORGAN}@example.invalid and 1 more`,
    );
  });
});

it("opens a draft from the list and goes back on mobile", async () => {
  await page.viewport(390, 844);
  const message = write(JORDAN, "Intro");
  await prepare([message]);
  await openAs(AVERY, "/approvals");
  await expect.element(region("Pending").getByRole("link")).toBeVisible();
  await expect.element(region("Recipients")).not.toBeInTheDocument();

  await region("Pending").getByRole("link").click();

  await expectText(region("Recipients"), message.body);
  await expect.element(region("Pending")).not.toBeInTheDocument();

  await button("Back").click();

  await expect.element(region("Pending").getByRole("link")).toBeVisible();
  await expect.element(region("Recipients")).not.toBeInTheDocument();
});

it("counts the waiting drafts in the sidebar and updates the count after a decision", async () => {
  await page.viewport(1440, 1360);
  const subjects = ["Intro", "Follow-up", "Update"];
  for (const subject of subjects) await prepare([write(JORDAN, subject)]);
  await openAs(AVERY, "/");
  const approvals = approvalsLink();

  await expect.element(approvals).toHaveTextContent("Approvals3");
  await expect.element(button("Avery Approver Approver")).toBeVisible();
  await approvals.click();
  const pending = region("Pending").getByRole("link");
  await expect.poll(() => pending.elements()).toHaveLength(subjects.length);
  for (const subject of subjects) {
    await expect.element(pending.filter({ hasText: subject })).toBeVisible();
  }

  await pending.filter({ hasText: "Intro" }).click();
  await button("Approve").click();

  await expectText(region("Decision history"), "Approved");
  await expect.element(approvals).toHaveTextContent("Approvals2");
  await approvals.click();
  await expect.poll(() => pending.elements()).toHaveLength(2);
});

describe("Sidebar count after another session changes the drafts", () => {
  const pendingDrafts = () => region("Pending").getByRole("link");

  beforeEach(async () => {
    await page.viewport(1280, 800);
  });

  it("matches the Pending list when the Approvals page opens", async () => {
    await prepare([write(JORDAN, "Intro")]);
    await openAs(AVERY, "/");
    await expect.element(approvalsLink()).toHaveTextContent("Approvals1");
    await prepare([write(JORDAN, "Follow-up")]);
    const newest = await prepare([write(JORDAN, "Update")]);

    await approvalsLink().click();

    await expect.poll(() => pendingDrafts().elements()).toHaveLength(3);
    await expect.element(approvalsLink()).toHaveTextContent("Approvals3");

    await page.getByRole("link", { name: "Today" }).click();
    await approve(newest);
    await approvalsLink().click();

    await expect.poll(() => pendingDrafts().elements()).toHaveLength(2);
    await expect.element(approvalsLink()).toHaveTextContent("Approvals2");
    await expectText(region("Recipients"), write(JORDAN, "Follow-up").body);
  });

  it("comes back with the Pending list when Retry succeeds", async () => {
    await prepare([write(JORDAN, "Intro")]);
    session.isServerDown = true;
    await openAs(AVERY, "/approvals");
    await expectText(page.getByRole("alert"), "Approvals could not be loaded.");
    await expect.element(approvalsLink()).toHaveTextContent("Approvals");
    session.isServerDown = false;

    await button("Retry").click();

    await expect.poll(() => pendingDrafts().elements()).toHaveLength(1);
    await expect.element(approvalsLink()).toHaveTextContent("Approvals1");
  });

  it("drops a draft that turns out to be decided when it opens", async () => {
    const draft = await prepare([write(JORDAN, "Intro")]);
    await prepare([write(JORDAN, "Update")]);
    await openAs(AVERY, "/approvals");
    await expect.poll(() => pendingDrafts().elements()).toHaveLength(2);
    await expectText(region("Recipients"), write(JORDAN, "Update").body);
    await waitForRequests();
    await approve(draft);

    await pendingDrafts().filter({ hasText: "Intro" }).click();

    await expectText(region("Decision history"), "Approved");
    await expect.element(approvalsLink()).toHaveTextContent("Approvals1");
    await expectText(region("Decided"), "Intro");
    await expect.poll(() => pendingDrafts().elements()).toHaveLength(1);
  });

  it("updates when the draft is reloaded after a refused decision", async () => {
    const message = write(JORDAN, "Intro");
    const { draft_id, revision_id } = await prepare([message]);
    await openAs(AVERY, `/approvals/${draft_id}`);
    await expect.element(button("Approve")).toBeVisible();
    await callAs(TAYLOR, "revise_outreach_draft", {
      p_draft_id: draft_id,
      p_expected_revision_id: revision_id,
      p_recipients: [{ ...message, body: "A second synthetic version." }],
    });
    await button("Approve").click();
    await expect.element(button("Load the new version")).toBeVisible();
    await expect.element(approvalsLink()).toHaveTextContent("Approvals1");
    await prepare([write(MORGAN, "Update")]);

    await button("Load the new version").click();

    await expect.element(button("Approve")).toBeVisible();
    await expect.element(approvalsLink()).toHaveTextContent("Approvals2");
  });
});

describe("Approvals in French", () => {
  const expectNoRawKey = () =>
    expect(document.body.innerHTML).not.toContain("crm.approvals.");

  beforeEach(async () => {
    await page.viewport(1280, 800);
    await i18nProvider.changeLocale("fr");
  });

  afterEach(async () => {
    await i18nProvider.changeLocale("en");
  });

  it("shows the queue and draft review in French", async () => {
    const rejected = await prepare([write(MORGAN, "Intro")]);
    await callAs(AVERY, "decide_outreach_draft", {
      p_draft_id: rejected.draft_id,
      p_revision_id: rejected.revision_id,
      p_content_hash: rejected.content_hash,
      p_decision: "rejected",
      p_reason: "Trop tôt",
    });
    const messages = [write(JORDAN, "Update"), write(MORGAN, "Update")];
    const { draft_id, revision_id } = await prepare(messages);

    await openAs(AVERY, "/approvals", i18nProvider);

    await expect
      .element(page.getByRole("heading", { level: 1, name: "Approbations" }))
      .toBeVisible();
    await expect
      .element(
        page.getByText(
          "Lisez chaque destinataire et le message exact avant de décider.",
        ),
      )
      .toBeVisible();
    const pending = region("En attente").getByRole("link");
    for (const text of [
      `2 destinataires : prospect-${JORDAN}@example.invalid, prospect-${MORGAN}@example.invalid`,
      "Version 1, préparée par Taylor Teammate à ",
    ]) {
      await expectText(pending, text);
    }
    for (const text of [
      `1 destinataire : prospect-${MORGAN}@example.invalid`,
      "Refusé par Avery Approver, ",
    ]) {
      await expectText(region("Traités").getByRole("link"), text);
    }

    await region("Traités").getByRole("link").click();

    await expectText(region("Historique des décisions"), "Motif : Trop tôt");
    expectNoRawKey();

    await pending.click();

    await expect.element(region("Relecture du brouillon")).toBeVisible();
    await expect
      .element(page.getByText("E-mail", { exact: true }))
      .toBeVisible();
    await expectText(region("Destinataires"), "Directe");
    await expectText(
      region("Historique des décisions"),
      "Aucune décision enregistrée pour le moment.",
    );
    await expect
      .element(page.getByLabelText("Motif (facultatif)"))
      .toBeVisible();
    await expect
      .element(button("Refuser pour les 2 destinataires"))
      .toBeVisible();
    expectNoRawKey();

    await callAs(TAYLOR, "revise_outreach_draft", {
      p_draft_id: draft_id,
      p_expected_revision_id: revision_id,
      p_recipients: messages.map((message) => ({
        ...message,
        body: "A second synthetic version.",
      })),
    });
    await button("Approuver pour les 2 destinataires").click();

    await expectText(
      page.getByRole("alert"),
      "Ce brouillon a changé après son ouverture. Rien n’a été approuvé ni envoyé. Relisez la nouvelle version.",
    );
    expectNoRawKey();

    await button("Charger la nouvelle version").click();
    await button("Approuver pour les 2 destinataires").click();

    await expectText(region("Historique des décisions"), "Approuvé");
    expectNoRawKey();
  });

  it("explains an empty queue in French", async () => {
    await openAs(AVERY, "/approvals", i18nProvider);

    await expect
      .element(page.getByText("Aucun brouillon en attente d’approbation"))
      .toBeVisible();
    await expect
      .element(page.getByText(/^Les nouveaux brouillons apparaissent ici/))
      .toBeVisible();
    expectNoRawKey();
  });

  const PROBLEMS: Record<DecisionErrorKey | "not_refreshed", RegExp> = {
    stale: /^Ce brouillon a changé/,
    forbidden: /^Vous ne pouvez pas décider/,
    recipient_restricted: /^Un destinataire est désormais/,
    conflict: /^Cette version a déjà fait l’objet/,
    invalid: /^Le motif n’a pas été accepté/,
    not_found: /^Ce brouillon n’existe pas/,
    unknown: /^La décision n’a pas pu être confirmée/,
    not_refreshed: /^La décision a été enregistrée/,
  };

  it.each(Object.entries(PROBLEMS))(
    "explains the %s decision problem in French",
    (problem, french) => {
      expect(
        i18nProvider.translate(`crm.approvals.problems.${problem}`),
      ).toMatch(french);
    },
  );
});
