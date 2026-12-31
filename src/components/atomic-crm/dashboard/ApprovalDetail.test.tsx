import type { ReactNode } from "react";
import { render } from "vitest-browser-react";
import { commands, page, userEvent, type Locator } from "vitest/browser";

import { useIsMobile } from "@/hooks/use-mobile";
import { StoryWrapper } from "@/test/StoryWrapper";
import { Layout } from "../layout/Layout";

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
  return { member: null as Member | null, isServerDown: false };
});
vi.mock("../providers/supabase/supabase", async () => {
  const { createClient } = await import("@supabase/supabase-js");
  const client = createClient("http://crm.invalid", "test-key", {
    auth: { persistSession: false },
    global: {
      fetch: async (input, init) => {
        if (session.isServerDown) return new Response(null, { status: 403 });
        const { pathname, search } = new URL(String(input));
        const { status, body } = await commands.requestCrm(
          session.member!.userId,
          `${pathname}${search}`,
          init?.body ? String(init.body) : null,
        );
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

const openAs = (member: Member, path: string) => {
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
    >
      <div />
    </StoryWrapper>,
  );
};

const region = (name: string) =>
  page.getByRole("region", { name, exact: true });
const button = (name: string) =>
  page.getByRole("button", { name, exact: true });
// The person card in the sidebar is a button that names the approver.
const decisionButtons = () =>
  page.getByRole("main").getByRole("button", { name: /approve|reject/i });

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
    for (const { messages, badge, reason } of choices) {
      const decided = region("Decided")
        .getByRole("link")
        .filter({ hasText: reason });
      for (const fact of [
        messages[0].subject,
        badge,
        "Version 1",
        "Decided by Avery Approver",
      ]) {
        await expectText(decided, fact);
      }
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
    const first = await prepare([write(JORDAN, "Intro")]);
    await openAs(AVERY, "/");
    await expect.element(approvalsLink()).toHaveTextContent("Approvals1");
    await prepare([write(JORDAN, "Follow-up")]);
    await prepare([write(JORDAN, "Update")]);

    await approvalsLink().click();

    await expect.poll(() => pendingDrafts().elements()).toHaveLength(3);
    await expect.element(approvalsLink()).toHaveTextContent("Approvals3");

    await page.getByRole("link", { name: "Today" }).click();
    await approve(first);
    await approvalsLink().click();

    await expect.poll(() => pendingDrafts().elements()).toHaveLength(2);
    await expect.element(approvalsLink()).toHaveTextContent("Approvals2");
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
    await openAs(AVERY, "/approvals");
    await expect.element(pendingDrafts()).toBeVisible();
    await expect.element(approvalsLink()).toHaveTextContent("Approvals1");
    await approve(draft);

    await pendingDrafts().click();

    await expectText(region("Decision history"), "Approved");
    await expect.element(approvalsLink()).toHaveTextContent("Approvals");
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
