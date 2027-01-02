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
    readGate: null as Promise<void> | null,
    heldRead: "",
    heldRequests: 0,
    failedRead: "",
    decisionGate: null as Promise<void> | null,
    decisionRequests: [] as Record<string, unknown>[],
  };
});
vi.mock("../providers/supabase/supabase", async () => {
  const { createClient } = await import("@supabase/supabase-js");
  const client = createClient("http://crm.invalid", "test-key", {
    auth: { persistSession: false },
    global: {
      fetch: async (input, init) => {
        const { pathname, search } = new URL(String(input));
        const isRead = (part: string) =>
          part !== "" && `${pathname}${search}`.includes(part);
        if (isRead(session.heldRead)) {
          session.heldRequests += 1;
          await session.readGate;
        }
        if (session.isServerDown || isRead(session.failedRead)) {
          return new Response(null, { status: 403 });
        }
        if (pathname.endsWith("/rpc/decide_outreach_draft")) {
          session.decisionRequests.push(JSON.parse(String(init!.body)));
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
    ({
      data: {
        session: {
          user: session.member && {
            ...session.member,
            id: session.member.userId,
          },
        },
      },
      error: null,
    }) as never;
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
const MAXIMILIANA = 3824;
const RILEY = 3826;
const HARBORVIEW_OFFICE = 3820;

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
type Message = Omit<ReturnType<typeof write>, "subject"> & {
  subject: string | null;
  channel_scope?: "shared";
  company_id?: number;
};

const callAs = ({ userId }: Member, name: string, args: object) =>
  commands.requestCrm(userId, `/rest/v1/rpc/${name}`, JSON.stringify(args));

const toDraft = ({ status, body }: { status: number; body: unknown }) => {
  expect(status).toBe(200);
  const [{ draft_id, revision_id, content_hash }] = body as Draft[];
  return { draft_id, revision_id, content_hash };
};

const prepare = async (
  recipients: Message[],
  channel: "email" | "text" = "email",
): Promise<Draft> =>
  toDraft(
    await callAs(TAYLOR, "create_outreach_draft", {
      p_draft: { channel, recipients },
    }),
  );

const prepareAsAvery = async (
  recipients: Message[],
  sender_account_id: string | null,
): Promise<Draft> =>
  toDraft(
    await callAs(AVERY, "create_outreach_draft", {
      p_draft: { channel: "email", recipients, sender_account_id },
    }),
  );

const revise = async (
  { draft_id, revision_id }: Draft,
  recipients: Message[],
  member = TAYLOR,
): Promise<Draft> =>
  toDraft(
    await callAs(member, "revise_outreach_draft", {
      p_draft_id: draft_id,
      p_expected_revision_id: revision_id,
      p_recipients: recipients,
    }),
  );

const decide = (
  { draft_id, revision_id, content_hash }: Draft,
  decision: "approved" | "rejected",
  reason: string | null = null,
) =>
  callAs(AVERY, "decide_outreach_draft", {
    p_draft_id: draft_id,
    p_revision_id: revision_id,
    p_content_hash: content_hash,
    p_decision: decision,
    p_reason: reason,
  });

const approve = (draft: Draft) => decide(draft, "approved");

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
const recipientPart = (surface: string) =>
  region(surface === "mobile" ? "Recipient" : "Recipients");
// The person card in the sidebar is a button that names the approver.
const decisionButtons = () =>
  page.getByRole("main").getByRole("button", { name: /approve|reject/i });

const holdReads = (part: string) => {
  let release = () => {};
  session.readGate = new Promise((resolve) => {
    release = resolve;
  });
  session.heldRead = part;
  return release;
};

const waitForRequests = () => expect.poll(() => session.openRequests).toBe(0);

const expectText = (container: Locator, text: string) =>
  expect
    .element(container)
    .toMatchTextContent(text, { normalizeWhitespace: false });

const expectMessage = async (body: string) => {
  for (const paragraph of body.split("\n\n")) {
    await expectText(region("Message"), paragraph);
  }
};
const expectDecision = (sentence: string) =>
  expect
    .element(page.getByText(new RegExp(`${sentence} by Avery Approver at `)))
    .toBeVisible();

const reasonField = () => page.getByLabelText("Reason (optional)");

const expectLoadError = async (message: string) => {
  await expectText(page.getByRole("alert"), message);
  await expect.element(button("Retry")).toBeVisible();
};

const approvalsLink = () =>
  page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: /^Approvals/ });

beforeEach(async () => {
  session.isServerDown = false;
  session.readGate = null;
  session.heldRead = "";
  session.heldRequests = 0;
  session.failedRead = "";
  session.decisionGate = null;
  session.decisionRequests = [];
  await commands.resetApprovals();
}, DATABASE_START_MS);

describe.each(VIEWPORTS)(
  "Approvals on $surface",
  ({ surface, width, height }) => {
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
          outcome: "You approved version 1. Any edit needs a new decision.",
        },
        {
          messages: [write(MORGAN, "Follow-up")],
          action: "Reject",
          decision: "rejected",
          badge: "Rejected",
          reason: "The synthetic follow-up is too early",
          outcome: "You rejected version 1. Any edit needs a new decision.",
        },
        {
          messages: [write(JORDAN, "Update"), write(MORGAN, "Update")],
          action: "Approve all 2 recipients",
          decision: "approved",
          badge: "Approved",
          reason: "Checked both synthetic texts",
          outcome:
            "You approved version 1 for all 2 recipients. Any edit needs a new decision.",
        },
      ];
      const saved = [];

      for (const { messages, action, reason, decision, outcome } of choices) {
        const draft = await prepare(messages);
        const screen = await openAs(AVERY, "/approvals");
        await region("Pending").getByRole("link").click();
        for (const [index, { body, recipient_address }] of messages.entries()) {
          if (index > 0) await button("Next recipient").click();
          await expectText(recipientPart(surface), recipient_address);
          await expectMessage(body);
        }
        await userEvent.fill(page.getByLabelText("Reason (optional)"), reason);
        await button(action).click();
        await expectDecision(`Version 1 was ${decision}`);
        await expect
          .element(region("Decision"))
          .toMatchTextContent(new RegExp(`^${outcome}$`));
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
      const { messages, reason } = choices[0];
      await region("Decided")
        .getByRole("link")
        .filter({ hasText: messages[0].subject })
        .click();
      await expectDecision("Version 1 was approved");
      await expect
        .element(page.getByText(new RegExp(`: "${reason}"$`)))
        .toBeVisible();
      await expect.element(region("Decision")).not.toBeInTheDocument();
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
      await expectMessage(message.body);
      await expect.element(decisionButtons()).not.toBeInTheDocument();
      expect(await readDecisions()).toEqual([]);

      await button("Load the new version").click();
      await expectMessage(revisedBody);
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
        if (surface === "mobile" && messages.length > 1) {
          await button("Next recipient").click();
        }
        const restricted =
          surface === "mobile"
            ? region("Recipient")
            : region("Recipients")
                .getByRole("listitem")
                .filter({ hasText: "Do not contact" });
        await expectText(
          restricted,
          "Do not contact: this person asked not to be contacted.",
        );
        await expectText(restricted, "Morgan Prospect");
        const banner = page.getByRole("alert");
        await expectText(
          banner,
          "This draft cannot be approved because it has a do-not-contact recipient. You can still reject it.",
        );
        await expect
          .element(
            banner.getByRole("button", { name: rejectName, exact: true }),
          )
          .toBeVisible();
        await expect.element(button(approveName)).not.toBeInTheDocument();
        await userEvent.fill(
          page.getByLabelText("Reason (optional)"),
          "Asked not to be contacted",
        );
        await button(rejectName).click();

        await expectDecision("Version 1 was rejected");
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
        recipientPart(surface),
        "Do not contact: there is a legal restriction.",
      );
      await expect.element(button("Reject")).toBeEnabled();
      await expect.element(button("Approve")).not.toBeInTheDocument();
      expect(await readDecisions()).toEqual([]);
    });

    it("refuses to approve a draft whose contact was merged into a do-not-contact contact", async () => {
      const draft = await prepare([write(RILEY, "Intro")]);
      await commands.restrictContact(MORGAN, "requested");
      const merge = await callAs(TAYLOR, "merge_contacts", {
        loser_id: RILEY,
        winner_id: MORGAN,
      });
      expect(merge.status).toBe(200);

      const refusal = await approve(draft);

      expect(refusal).toMatchObject({
        status: 403,
        body: { hint: "crm_approval_recipient_restricted" },
      });
      await openAs(AVERY, `/approvals/${draft.draft_id}`);
      await expectText(
        recipientPart(surface),
        "Do not contact: this person asked not to be contacted.",
      );
      await expect.element(button("Reject")).toBeEnabled();
      await expect.element(button("Approve")).not.toBeInTheDocument();
      expect(await readDecisions()).toEqual([]);
    });

    it("approves an unrestricted recipient while another contact is do-not-contact", async () => {
      const { draft_id } = await prepare([write(JORDAN, "Intro")]);
      await commands.restrictContact(MORGAN, "requested");
      await openAs(AVERY, `/approvals/${draft_id}`);

      await button("Approve").click();

      await expectDecision("Version 1 was approved");
      expect(await readDecisions()).toMatchObject([
        { draft_id, decision: "approved" },
      ]);
    });

    it("gives an ordinary teammate no approval action on the page or the server", async () => {
      const message = write(JORDAN, "Intro");
      const { draft_id, revision_id, content_hash } = await prepare([message]);

      await openAs(TAYLOR, `/approvals/${draft_id}`);

      await expectMessage(message.body);
      await expect
        .element(page.getByText(/was (approved|rejected)/))
        .not.toBeInTheDocument();
      await expect.element(decisionButtons()).not.toBeInTheDocument();
      await expect.element(reasonField()).not.toBeInTheDocument();
      await expectText(
        region("Decision"),
        "You cannot decide this draft. Only a designated approver who did not prepare it can.",
      );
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

    it("lets an approver approve a draft they wrote that sends from their own inbox", async () => {
      const inbox = await commands.connectGoogleAccount(AVERY.userId);
      const { draft_id } = await prepareAsAvery(
        [write(JORDAN, "Intro")],
        inbox,
      );
      const ownDecision = page.getByText(
        /You approved your own draft \(version 1\) at [^.]+\.$/,
      );
      const screen = await openAs(AVERY, `/approvals/${draft_id}`);
      await expectText(
        region("Decision"),
        "You wrote this draft. You can approve it because it sends from your own inbox.",
      );
      await expect.element(button("Reject")).toBeVisible();
      await expect.element(page.getByRole("alert")).not.toBeInTheDocument();

      await button("Approve").click();

      await expect.element(ownDecision).toBeVisible();
      await expect
        .element(region("Decision"))
        .toMatchTextContent(
          /^You approved version 1 of your own draft\. Any edit needs a new decision\.$/,
        );
      await screen.unmount();
      const reopened = await openAs(AVERY, "/approvals");
      await expectText(
        region("Decided").getByRole("link"),
        "You approved your own draft, ",
      );
      await region("Decided").getByRole("link").click();
      await expect.element(ownDecision).toBeVisible();
      await expect.element(region("Decision")).not.toBeInTheDocument();
      await reopened.unmount();
      await openAs(TAYLOR, `/approvals/${draft_id}`);
      await expect
        .element(
          page.getByText(
            /Avery Approver approved their own draft \(version 1\) at /,
          ),
        )
        .toBeVisible();
      expect(
        await commands.readSavedRows(
          "select decision, is_self_approval from public.crm_outreach_approval_decisions",
        ),
      ).toEqual([{ decision: "approved", is_self_approval: true }]);
      expect(await readDeliveryAttempts()).toEqual([]);
    });

    it("names every recipient when an approver approves their own batch", async () => {
      const inbox = await commands.connectGoogleAccount(AVERY.userId);
      const { draft_id } = await prepareAsAvery(
        [write(JORDAN, "Update"), write(MORGAN, "Update")],
        inbox,
      );
      await openAs(AVERY, `/approvals/${draft_id}`);

      await button("Approve all 2 recipients").click();

      await expectText(
        region("Decision"),
        "You approved version 1 of your own draft for all 2 recipients. Any edit needs a new decision.",
      );
    });

    it("does not say an approver can approve their own draft to a do-not-contact recipient", async () => {
      const inbox = await commands.connectGoogleAccount(AVERY.userId);
      const { draft_id } = await prepareAsAvery(
        [write(MORGAN, "Intro")],
        inbox,
      );
      await commands.restrictContact(MORGAN, "requested");

      await openAs(AVERY, `/approvals/${draft_id}`);

      await expect.element(button("Reject")).toBeVisible();
      await expect.element(button("Approve")).not.toBeInTheDocument();
      await expect
        .element(page.getByText(/You can approve it/))
        .not.toBeInTheDocument();
    });

    it("keeps the author's approval apart from the other decisions in the history", async () => {
      const inbox = await commands.connectGoogleAccount(AVERY.userId);
      const first = await prepareAsAvery([write(JORDAN, "First")], inbox);
      await decide(first, "rejected", "Too long");
      const second = await revise(first, [write(JORDAN, "Second")], AVERY);
      await approve(second);
      await revise(second, [write(JORDAN, "Third")], AVERY);
      await openAs(AVERY, `/approvals/${first.draft_id}`);

      await button("Show history").click();

      await expect
        .poll(() =>
          page
            .getByRole("list", { name: "Decision history" })
            .getByRole("listitem")
            .elements()
            .map(({ textContent }) =>
              textContent!.replace(/ at \d+:\d\d [AP]M/, " at TIME"),
            ),
        )
        .toEqual([
          "You approved your own draft (version 2) at TIME.",
          'Version 1 was rejected by Avery Approver at TIME: "Too long"',
        ]);
    });

    it.each([
      {
        situation: "sends from a teammate's inbox",
        prepareDraft: async () =>
          prepareAsAvery(
            [write(JORDAN, "Intro")],
            await commands.connectGoogleAccount(TAYLOR.userId),
          ),
        explanation:
          "You wrote this draft, and it does not send from your own connected inbox. Another approver must decide.",
      },
      {
        situation: "has no chosen inbox",
        prepareDraft: () => prepareAsAvery([write(JORDAN, "Intro")], null),
        explanation:
          "You wrote this draft, and it does not send from your own connected inbox. Another approver must decide.",
      },
      {
        situation: "was also prepared by a teammate who is not an approver",
        prepareDraft: async () =>
          revise(
            await prepareAsAvery(
              [write(JORDAN, "Intro")],
              await commands.connectGoogleAccount(AVERY.userId),
            ),
            [write(JORDAN, "Second intro")],
          ),
        explanation:
          "Another teammate also prepared a version of this draft. Another approver must decide.",
      },
    ])(
      "leaves an approver's own draft to another approver when it $situation",
      async ({ prepareDraft, explanation }) => {
        const draft = await prepareDraft();

        await openAs(AVERY, `/approvals/${draft.draft_id}`);

        await expect.element(region("Decision")).toHaveTextContent(explanation);
        await expect.element(decisionButtons()).not.toBeInTheDocument();
        await expect.element(reasonField()).not.toBeInTheDocument();
        expect((await approve(draft)).body).toMatchObject({
          hint: "crm_approval_forbidden",
        });
        expect(await readDecisions()).toEqual([]);
      },
    );

    it("shows the empty state when no draft exists", async () => {
      await openAs(AVERY, "/approvals");

      await expect
        .element(page.getByText("No drafts are waiting for approval"))
        .toBeVisible();
      await expect.element(region("Decided")).not.toBeInTheDocument();
    });
  },
);

describe.each(VIEWPORTS)(
  "Draft review on $surface",
  ({ surface, width, height }) => {
    const isPhone = surface === "mobile";
    const readMessage = () =>
      (region("Message").element() as HTMLElement).innerText;
    const recipientRows = () => region("Recipients").getByRole("listitem");

    beforeEach(async () => {
      await page.viewport(width, height);
    });

    it("steps through every recipient's message with the keyboard", async () => {
      const messages = [JORDAN, MORGAN, CASEY].map((id) => write(id, "Update"));
      const { draft_id } = await prepare(messages);
      await openAs(AVERY, `/approvals/${draft_id}`);
      const names = ["Jordan Prospect", "Morgan Prospect", "Casey Prospect"];
      const expectShown = async (index: number) => {
        const { subject, body, recipient_address } = messages[index];
        const heading = isPhone
          ? `Recipient ${index + 1} of 3`
          : `Message to ${names[index]}`;
        await expect
          .element(page.getByRole("heading", { name: heading }))
          .toBeVisible();
        if (isPhone) {
          await expectText(region("Recipient"), names[index]);
          await expectText(region("Recipient"), recipient_address);
        } else {
          await expectText(region("Message"), `${index + 1} of 3`);
        }
        expect(readMessage().endsWith(`${subject}\n\n${body}`)).toBe(true);
      };
      await expectShown(0);

      (button("Previous recipient").element() as HTMLElement).focus();
      await userEvent.tab();
      await expect.element(button("Next recipient")).toHaveFocus();
      for (const index of [1, 2, 0]) {
        await userEvent.keyboard("{Enter}");
        await expectShown(index);
      }
      await userEvent.tab({ shift: true });
      await expect.element(button("Previous recipient")).toHaveFocus();
      for (const index of [2, 1]) {
        await userEvent.keyboard(" ");
        await expectShown(index);
      }
    });

    it("starts again at the first message when a new version is loaded", async () => {
      const messages = [write(JORDAN, "Update"), write(MORGAN, "Update")];
      const draft = await prepare(messages);
      await openAs(AVERY, `/approvals/${draft.draft_id}`);
      await button("Next recipient").click();
      const reader = region(isPhone ? "Recipient" : "Message");
      await expectText(reader, "Morgan Prospect");
      await revise(draft, [write(JORDAN, "Shorter update")]);

      await button("Approve all 2 recipients").click();
      await button("Load the new version").click();

      await expectText(reader, "Jordan Prospect");
      await expectMessage(write(JORDAN, "Shorter update").body);
      await expect.element(button("Next recipient")).not.toBeInTheDocument();
      await expect
        .element(button("Previous recipient"))
        .not.toBeInTheDocument();
    });

    it("shows long names and addresses in full with their channel scope", async () => {
      const longAddress = `${"maximiliana.alexandrina.".repeat(2)}${"x".repeat(12)}@${"northern-region.".repeat(6)}example.invalid`;
      const { draft_id } = await prepare([
        write(JORDAN, "Update"),
        {
          ...write(MAXIMILIANA, "Update"),
          recipient_address: longAddress,
          channel_scope: "shared",
          company_id: HARBORVIEW_OFFICE,
        },
      ]);

      await openAs(AVERY, `/approvals/${draft_id}`);

      if (!isPhone) {
        await expectText(
          region("Recipients").getByRole("heading"),
          "2 recipients",
        );
      }
      const direct = isPhone ? region("Recipient") : recipientRows().nth(0);
      const shared = isPhone ? region("Recipient") : recipientRows().nth(1);
      await expectText(direct, `prospect-${JORDAN}@example.invalid`);
      await expect.element(direct.getByText("Direct")).toBeVisible();
      if (isPhone) await button("Next recipient").click();
      await expect.element(shared.getByText("Shared office")).toBeVisible();
      const row = shared.element().getBoundingClientRect();
      for (const text of [
        "Maximiliana-Alexandrina Featherstonehaugh-Cholmondeley of the Northern Region",
        longAddress,
      ]) {
        const element = shared.getByText(text, { exact: true }).element();
        const { overflow, textOverflow } = getComputedStyle(element);
        expect([overflow, textOverflow]).toEqual(["visible", "clip"]);
        expect(element.scrollWidth).toBeLessThanOrEqual(element.clientWidth);
        expect(element.getBoundingClientRect().right).toBeLessThan(row.right);
      }
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
    });

    it("names the newest earlier decision and opens all of them, newest first", async () => {
      const first = await prepare([write(JORDAN, "First")]);
      await decide(first, "rejected", "Shorten the opening.");
      const second = await revise(first, [write(JORDAN, "Second")]);
      await decide(second, "approved");
      const third = await revise(second, [write(JORDAN, "Third")]);
      await decide(third, "rejected", "Too early");
      await revise(third, [write(JORDAN, "Fourth")]);
      await openAs(AVERY, `/approvals/${first.draft_id}`);
      await expect
        .element(
          page.getByText(
            isPhone
              ? /^Version 4, prepared by Taylor Teammate at [^.]+$/
              : /^Version 4, prepared by Taylor Teammate at [^.]+\. Version 3 was rejected at [^.]+: "Too early"$/,
          ),
        )
        .toBeVisible();
      const history = page.getByRole("list", { name: "Decision history" });
      await expect.element(history).not.toBeInTheDocument();

      await button("Show history").click();

      await expect
        .poll(() =>
          history
            .getByRole("listitem")
            .elements()
            .map(({ textContent }) =>
              textContent!.replace(/ at \d+:\d\d [AP]M/, " at TIME"),
            ),
        )
        .toEqual([
          'Version 3 was rejected by Avery Approver at TIME: "Too early"',
          "Version 2 was approved by Avery Approver at TIME.",
          'Version 1 was rejected by Avery Approver at TIME: "Shorten the opening."',
        ]);
      await expect
        .element(button("Hide history"))
        .toHaveAttribute("aria-expanded", "true");

      await button("Hide history").click();

      await expect.element(history).not.toBeInTheDocument();
    });

    it("shows a single earlier decision in full, with no history to open", async () => {
      const first = await prepare([write(JORDAN, "First")]);
      await decide(first, "rejected", "Shorten the opening.");
      await revise(first, [write(JORDAN, "Second")]);

      await openAs(AVERY, `/approvals/${first.draft_id}`);

      const earlierDecision = page.getByText(
        /Version 1 was rejected at [^.]+: "Shorten the opening\."$/,
      );
      await expect.element(earlierDecision).toBeVisible();
      await expect.element(button("Show history")).not.toBeInTheDocument();
      if (!isPhone) return;
      await expect
        .element(
          page.getByText(/^Version 2, prepared by Taylor Teammate at [^.]+$/),
        )
        .toBeVisible();
      window.scrollTo(0, document.documentElement.scrollHeight);
      const { top, bottom } = earlierDecision.element().getBoundingClientRect();
      expect(top).toBeGreaterThan(
        region("Message").element().getBoundingClientRect().bottom,
      );
      expect(bottom).toBeLessThan(
        button("Approve").element().getBoundingClientRect().top,
      );
    });

    it("names a text message in the header and shows no subject", async () => {
      const address = "(555) 010-0151";
      const body = "Hello Jordan,\n\nThis is a synthetic text.";
      const { draft_id } = await prepare(
        [
          {
            contact_id: JORDAN,
            recipient_address: address,
            subject: null,
            body,
          },
        ],
        "text",
      );

      await openAs(AVERY, `/approvals/${draft_id}`);

      await expectText(recipientPart(surface), address);
      await expect
        .element(page.getByRole("heading", { name: "Text message", level: 2 }))
        .toBeVisible();
      if (!isPhone) {
        const chip = page
          .getByText("Text message", { exact: true })
          .elements()
          .find((element) => element.querySelector("svg"));
        expect(chip?.querySelector("svg")?.classList).toContain("lucide-phone");
      }
      await expect
        .element(page.getByText("Email", { exact: true }))
        .not.toBeInTheDocument();
      expect(readMessage()).toMatch(
        isPhone
          ? /^Hello Jordan/
          : /^Message to Jordan Prospect\s+Hello Jordan/,
      );
      expect(readMessage().endsWith(body)).toBe(true);
    });
  },
);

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
    await expectMessage(write(MORGAN, "Follow-up").body);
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

    await expectMessage(write(JORDAN, "Intro").body);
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
    await expectDecision("Version 1 was approved");
    await expectMessage(write(MORGAN, "Follow-up").body);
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
    await expectMessage(intro.body);
    await callAs(TAYLOR, "revise_outreach_draft", {
      p_draft_id: next.draft_id,
      p_expected_revision_id: next.revision_id,
      p_recipients: [{ ...intro, body: "A second synthetic version." }],
    });

    saveDecision();

    await expect.element(decidedRow("Follow-up")).toBeVisible();
    await expectText(pendingRow("Intro"), "Version 2");
    await expectMessage(intro.body);
  });

  it("sends the open draft's revision and content hash with the decision", async () => {
    await prepare([write(JORDAN, "Intro")]);
    const revised = await revise(await prepare([write(MORGAN, "Follow-up")]), [
      write(MORGAN, "Follow-up"),
      write(CASEY, "Follow-up"),
    ]);
    await openAs(AVERY, "/approvals");
    await expectOpen(pendingRow("Follow-up"));
    await pendingRow("Intro").click();
    await expectMessage(write(JORDAN, "Intro").body);
    await pendingRow("Follow-up").click();
    await expectMessage(write(MORGAN, "Follow-up").body);

    await button("Approve all 2 recipients").click();

    await expectOpen(decidedRow("Follow-up"));
    expect(session.decisionRequests).toEqual([
      {
        p_draft_id: revised.draft_id,
        p_revision_id: revised.revision_id,
        p_content_hash: revised.content_hash,
        p_decision: "approved",
        p_reason: null,
      },
    ]);
    expect(await readDecisions()).toMatchObject([
      { ...revised, recipient_count: 2, decision: "approved" },
    ]);
  });

  it("never carries a typed reason to another draft or version", async () => {
    const intro = await prepare([write(JORDAN, "Intro")]);
    await prepare([write(MORGAN, "Follow-up")]);
    await openAs(AVERY, `/approvals/${intro.draft_id}`);
    await userEvent.fill(reasonField(), "Typed for the intro");

    await pendingRow("Follow-up").click();
    await expectMessage(write(MORGAN, "Follow-up").body);
    await expect.element(reasonField()).toHaveValue("");

    await pendingRow("Intro").click();
    await expectMessage(write(JORDAN, "Intro").body);
    await expect.element(reasonField()).toHaveValue("");

    await userEvent.fill(reasonField(), "Typed for version 1");
    await revise(intro, [write(JORDAN, "Second intro")]);
    await button("Approve").click();
    await button("Load the new version").click();
    await expectMessage(write(JORDAN, "Second intro").body);
    await expect.element(reasonField()).toHaveValue("");
    expect(await readDecisions()).toEqual([]);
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

describe("Draft review on a phone", () => {
  const boxOf = (target: Locator) => target.element().getBoundingClientRect();
  const actionBar = () => button("Approve").element().parentElement!;
  const longMessage = {
    ...write(JORDAN, "Intro"),
    body: `${"A synthetic paragraph of the long text.\n\n".repeat(40)}Last line.`,
  };

  beforeEach(async () => {
    await page.viewport(390, 844);
  });

  it("keeps the decision in view and lets the message scroll clear of it", async () => {
    const { draft_id } = await prepare([longMessage]);
    await openAs(AVERY, `/approvals/${draft_id}`);
    await expect.element(button("Approve")).toBeVisible();
    const top = actionBar().getBoundingClientRect().top;
    const lastLine = region("Message").getByText("Last line.");
    expect(boxOf(lastLine).top).toBeGreaterThan(top);

    window.scrollTo(0, document.documentElement.scrollHeight);

    expect(actionBar().getBoundingClientRect().top).toBe(top);
    expect(boxOf(lastLine).bottom).toBeLessThan(top);
    expect(boxOf(reasonField()).bottom).toBeLessThan(top);
    expect(boxOf(reasonField()).top).toBeGreaterThan(
      boxOf(region("Message")).bottom,
    );
  });

  it("scrolls the reason clear of the decision when it takes the focus", async () => {
    const { draft_id } = await prepare([longMessage]);
    await openAs(AVERY, `/approvals/${draft_id}`);
    await expect.element(button("Approve")).toBeVisible();

    (reasonField().element() as HTMLElement).focus();

    await expect
      .poll(() => boxOf(reasonField()).bottom)
      .toBeLessThan(actionBar().getBoundingClientRect().top);
  });

  it("explains a refusal after the message in place of the decision", async () => {
    const { draft_id } = await prepare([longMessage]);
    await openAs(AVERY, `/approvals/${draft_id}`);
    await expect.element(button("Approve")).toBeEnabled();
    await commands.restrictContact(JORDAN, "legal");

    await button("Approve").click();

    const alert = page.getByRole("alert");
    await expect.element(alert).toHaveFocus();
    await expect.element(alert).toBeInViewport();
    await expect.element(decisionButtons()).not.toBeInTheDocument();
    expect(boxOf(alert).top).toBeGreaterThan(boxOf(region("Message")).bottom);
  });

  it("goes back to the queue from a draft opened by its address", async () => {
    const { draft_id } = await prepare([write(JORDAN, "Intro")]);
    await openAs(AVERY, `/approvals/${draft_id}`);

    await button("Back to approvals").click();

    await expect.element(region("Pending").getByRole("link")).toBeVisible();
  });
});

it("opens a draft from the list and goes back on mobile", async () => {
  await page.viewport(390, 844);
  const message = write(JORDAN, "Intro");
  await prepare([message]);
  await openAs(AVERY, "/approvals");
  await expect.element(region("Pending").getByRole("link")).toBeVisible();
  await expect.element(region("Recipient")).not.toBeInTheDocument();

  await region("Pending").getByRole("link").click();

  await expectMessage(message.body);
  await expect.element(region("Pending")).not.toBeInTheDocument();

  await button("Back to approvals").click();

  await expect.element(region("Pending").getByRole("link")).toBeVisible();
  await expect.element(region("Recipient")).not.toBeInTheDocument();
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

  await expectDecision("Version 1 was approved");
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
    await expectMessage(write(JORDAN, "Follow-up").body);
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
    await expectMessage(write(JORDAN, "Update").body);
    await waitForRequests();
    await approve(draft);

    await pendingDrafts().filter({ hasText: "Intro" }).click();

    await expectDecision("Version 1 was approved");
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

describe.each(VIEWPORTS)(
  "Failed refresh of the list on $surface",
  ({ surface, width, height }) => {
    const isPhone = surface === "mobile";
    const emptyState = () =>
      page.getByText("No drafts are waiting for approval");

    beforeEach(async () => {
      await page.viewport(width, height);
    });

    const leaveApprovals = async () => {
      if (!isPhone) {
        await page.getByRole("link", { name: "Today" }).click();
        await expect.element(region("Draft review")).not.toBeInTheDocument();
      }
      await waitForRequests();
    };
    const returnToApprovals = async () => {
      if (isPhone) window.dispatchEvent(new Event("visibilitychange"));
      else await approvalsLink().click();
    };

    it("shows the error in place of an earlier empty queue", async () => {
      await openAs(AVERY, "/approvals");
      await expect.element(emptyState()).toBeVisible();
      await leaveApprovals();
      await prepare([write(JORDAN, "Intro")]);
      session.isServerDown = true;

      await returnToApprovals();

      await expectLoadError("Approvals could not be loaded.");
      await expect.element(emptyState()).not.toBeInTheDocument();

      session.isServerDown = false;
      await button("Retry").click();

      await expectText(region("Pending").getByRole("link"), "Intro");
      await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
    });

    it("does not call the queue empty while it is still refreshing", async () => {
      await openAs(AVERY, "/approvals");
      await expect.element(emptyState()).toBeVisible();
      await leaveApprovals();
      const answer = holdReads("/rest/v1/");

      await returnToApprovals();

      await expect
        .element(region(isPhone ? "Pending" : "Draft review"))
        .toBeVisible();
      await expect.element(emptyState()).not.toBeInTheDocument();

      answer();

      await expect.element(emptyState()).toBeVisible();
    });

    it("shows the error in place of earlier pending drafts and opens none", async () => {
      const message = write(JORDAN, "Intro");
      await prepare([message]);
      await openAs(AVERY, "/approvals");
      await expect.element(region("Pending").getByRole("link")).toBeVisible();
      if (!isPhone) await expectMessage(message.body);
      await leaveApprovals();
      session.isServerDown = true;

      await returnToApprovals();

      await expectLoadError("Approvals could not be loaded.");
      await expect.element(region("Pending")).not.toBeInTheDocument();
      await expect.element(region("Message")).not.toBeInTheDocument();
      await expect.element(emptyState()).not.toBeInTheDocument();

      session.isServerDown = false;
      await button("Retry").click();

      await expectText(region("Pending").getByRole("link"), "Intro");
      if (!isPhone) await expectMessage(message.body);
    });
  },
);

describe("Failed refresh of a filtered list", () => {
  const PENDING_ONLY = `/approvals?filter=${encodeURIComponent('{"decision":"pending"}')}`;
  const emptyState = () => page.getByText("No drafts are waiting for approval");
  const refocusPage = () => window.dispatchEvent(new Event("visibilitychange"));

  beforeEach(async () => {
    await page.viewport(1280, 800);
    await openAs(AVERY, PENDING_ONLY);
    await expect.element(emptyState()).toBeVisible();
    await waitForRequests();
  });

  it("recovers the list and the review with one Retry", async () => {
    session.failedRead = "crm_outreach_approval_state";
    refocusPage();
    await expectLoadError("Approvals could not be loaded.");
    await expect.element(emptyState()).not.toBeInTheDocument();
    await waitForRequests();
    const message = write(JORDAN, "Intro");
    await prepare([message]);

    session.failedRead = "";
    await button("Retry").click();

    await expectText(region("Pending").getByRole("link"), "Intro");
    await expectMessage(message.body);
    await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
  });

  it("offers Retry when only the unfiltered queue fails", async () => {
    session.failedRead = "decision_id=not.is.null";

    refocusPage();

    const review = region("Draft review");
    await expectText(
      review.getByRole("alert"),
      "Approvals could not be loaded.",
    );
    await expect.element(emptyState()).not.toBeInTheDocument();

    session.failedRead = "";
    await review.getByRole("button", { name: "Retry" }).click();

    await expect.element(emptyState()).toBeVisible();
    await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
  });
});

describe("Failed refresh of an open draft", () => {
  const message = write(JORDAN, "Intro");

  beforeEach(async () => {
    await page.viewport(1280, 800);
  });

  it("shows the error in place of the earlier text until Retry succeeds", async () => {
    const draft = await prepare([message]);
    await openAs(AVERY, `/approvals/${draft.draft_id}`);
    await expectMessage(message.body);
    await waitForRequests();
    await revise(draft, [write(JORDAN, "Second intro")]);
    session.isServerDown = true;

    await button("Refresh").click();

    const review = region("Draft review");
    await expectText(
      review.getByRole("alert"),
      "This draft could not be loaded.",
    );
    await expect.element(region("Message")).not.toBeInTheDocument();
    await expect.element(decisionButtons()).not.toBeInTheDocument();

    session.isServerDown = false;
    await review.getByRole("button", { name: "Retry" }).click();

    await expectMessage(write(JORDAN, "Second intro").body);
    await expect.element(button("Approve")).toBeEnabled();
  });

  it("still says that the decision was saved when only the reload fails", async () => {
    const draft = await prepare([message]);
    let saveDecision = () => {};
    session.decisionGate = new Promise((resolve) => {
      saveDecision = resolve;
    });
    await openAs(AVERY, `/approvals/${draft.draft_id}`);
    await button("Approve").click();
    await expect.poll(() => session.decisionRequests).toHaveLength(1);
    await waitForRequests();
    session.isServerDown = true;

    saveDecision();

    const review = region("Draft review");
    await expectText(review.getByRole("alert"), "The decision was saved");
    await expectMessage(message.body);
    expect(await readDecisions()).toMatchObject([
      { ...draft, decision: "approved" },
    ]);

    session.isServerDown = false;
    await button("Reload the draft").click();

    await expectDecision("Version 1 was approved");
  });

  it("keeps the refusal when the new version cannot be loaded", async () => {
    const draft = await prepare([message]);
    await openAs(AVERY, `/approvals/${draft.draft_id}`);
    await expect.element(button("Approve")).toBeEnabled();
    await waitForRequests();
    await revise(draft, [write(JORDAN, "Second intro")]);
    await button("Approve").click();
    await expect.element(button("Load the new version")).toBeEnabled();
    await waitForRequests();
    session.isServerDown = true;

    await button("Load the new version").click();

    const refusal = region("Draft review").getByRole("alert");
    await expectText(refusal, "This draft could not be loaded.");
    await expectText(refusal, "Nothing was approved or sent.");

    session.isServerDown = false;
    await button("Load the new version").click();

    await expectMessage(write(JORDAN, "Second intro").body);
    await expect.element(button("Approve")).toBeEnabled();
    expect(await readDecisions()).toEqual([]);
  });

  const second = write(JORDAN, "Second intro");
  const third = write(MORGAN, "Third intro");

  const holdLoadOfSecondVersion = async () => {
    const draft = await prepare([message]);
    await openAs(AVERY, `/approvals/${draft.draft_id}`);
    await expect.element(button("Approve")).toBeEnabled();
    await waitForRequests();
    const revised = await revise(draft, [second]);
    await button("Approve").click();
    await expect.element(button("Load the new version")).toBeEnabled();
    await waitForRequests();
    const release = holdReads("crm_outreach_recipient_restrictions");
    await button("Load the new version").click();
    await expect.poll(() => session.heldRequests).toBe(1);
    session.heldRead = "";
    await waitForRequests();
    await revise(revised, [third]);
    const answer = async () => {
      release();
      await expect.poll(() => session.openRequests).toBeGreaterThan(0);
      await waitForRequests();
    };
    return answer;
  };

  it("keeps the version of a later refresh when an older load answers", async () => {
    const answerOlderLoad = await holdLoadOfSecondVersion();
    await button("Refresh").click();
    await expectMessage(third.body);
    await waitForRequests();

    await answerOlderLoad();

    await expectMessage(third.body);
    await expectText(region("Recipients"), third.recipient_address);
  });

  it("keeps the error of a later refresh when an older load answers", async () => {
    const answerOlderLoad = await holdLoadOfSecondVersion();
    const review = region("Draft review");
    session.isServerDown = true;
    await button("Refresh").click();
    await expectText(
      review.getByRole("alert"),
      "This draft could not be loaded.",
    );
    session.isServerDown = false;

    await answerOlderLoad();

    await expectText(
      review.getByRole("alert"),
      "This draft could not be loaded.",
    );
    await expect.element(region("Message")).not.toBeInTheDocument();

    await review.getByRole("button", { name: "Retry" }).click();

    await expectMessage(third.body);
    await expect.element(button("Approve")).toBeEnabled();
  });

  it("keeps the version loaded on reopening when an older load answers", async () => {
    await prepare([write(CASEY, "Update")]);
    const answerOlderLoad = await holdLoadOfSecondVersion();
    const openFromQueue = (subject: string) =>
      region("Pending").getByRole("link").filter({ hasText: subject }).click();
    await openFromQueue("Update");
    await expectMessage(write(CASEY, "Update").body);
    await waitForRequests();
    await openFromQueue("intro");
    await expectMessage(third.body);
    await waitForRequests();

    await answerOlderLoad();

    await expectMessage(third.body);
  });

  it("keeps a typed reason while the version stays the same", async () => {
    const draft = await prepare([message]);
    await openAs(AVERY, `/approvals/${draft.draft_id}`);
    await userEvent.fill(reasonField(), "Checked the synthetic intro");
    await waitForRequests();
    const failRefresh = async () => {
      session.isServerDown = true;
      await button("Refresh").click();
      await expectText(
        region("Draft review").getByRole("alert"),
        "This draft could not be loaded.",
      );
      await expect.element(decisionButtons()).not.toBeInTheDocument();
      session.isServerDown = false;
    };
    await failRefresh();

    await button("Refresh").click();

    await expect.element(button("Approve")).toBeVisible();
    await expect
      .element(reasonField())
      .toHaveValue("Checked the synthetic intro");

    await waitForRequests();
    await failRefresh();
    await revise(draft, [second]);
    await button("Refresh").click();

    await expectMessage(second.body);
    await expect.element(reasonField()).toHaveValue("");
  });

  describe("after a refused decision", () => {
    const RESTRICTED = "A recipient is now marked do not contact.";
    const LOAD_ERROR = "This draft could not be loaded.";
    const reason = "Checked the synthetic intro";
    const review = region("Draft review");

    const openWithReason = async () => {
      const draft = await prepare([message]);
      await openAs(AVERY, `/approvals/${draft.draft_id}`);
      await userEvent.fill(reasonField(), reason);
      await waitForRequests();
      return draft;
    };
    const approveRestricted = async () => {
      await commands.restrictContact(JORDAN, "legal");
      await button("Approve").click();
      await expectText(review.getByRole("alert"), RESTRICTED);
      await waitForRequests();
    };
    const expectRejectOnly = async () => {
      await expectText(
        region("Recipients"),
        "Do not contact: there is a legal restriction.",
      );
      await expect.element(button("Reject")).toBeEnabled();
      await expect.element(button("Approve")).not.toBeInTheDocument();
      await expect.element(button("Reload the draft")).not.toBeInTheDocument();
      await expect.element(page.getByText(RESTRICTED)).not.toBeInTheDocument();
      await expect.element(page.getByText(LOAD_ERROR)).not.toBeInTheDocument();
      await expect.element(reasonField()).toHaveValue(reason);
    };

    it.each([
      { title: "a failed refresh", isReloadTried: false },
      { title: "a failed reload and refresh", isReloadTried: true },
    ])(
      "offers the allowed decision when Retry succeeds after $title",
      async ({ isReloadTried }) => {
        const draft = await openWithReason();
        await approveRestricted();
        session.failedRead = "crm_outreach_recipient_restrictions";
        if (isReloadTried) {
          await button("Reload the draft").click();
          await expectText(review.getByRole("alert"), LOAD_ERROR);
          await waitForRequests();
        }
        await button("Refresh").click();
        await expect.element(button("Retry")).toBeVisible();
        await waitForRequests();

        session.failedRead = "";
        await button("Retry").click();

        await expectRejectOnly();

        await revise(draft, [second]);
        await button("Reject").click();

        await expectText(
          review.getByRole("alert"),
          "Nothing was approved or sent.",
        );
        await expect
          .element(page.getByText(LOAD_ERROR))
          .not.toBeInTheDocument();
      },
    );

    it("offers the allowed decision when Refresh succeeds", async () => {
      await openWithReason();
      await approveRestricted();

      await button("Refresh").click();

      await expectRejectOnly();
    });

    it("keeps the refusal when a load from before it answers", async () => {
      await openWithReason();
      const answer = holdReads("crm_outreach_drafts");
      await button("Refresh").click();
      await expect.poll(() => session.heldRequests).toBe(1);
      session.heldRead = "";
      await approveRestricted();

      answer();

      await expectText(
        region("Recipients"),
        "Do not contact: there is a legal restriction.",
      );
      await expectText(review.getByRole("alert"), RESTRICTED);
      await button("Reload the draft").click();
      await expectRejectOnly();
    });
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

    await expect
      .element(
        page.getByText(
          /^Version 1, préparée par Taylor Teammate à \d\d:\d\d\. La version 1 a été refusée par Avery Approver à \d\d:\d\d : « Trop tôt »$/,
        ),
      )
      .toBeVisible();
    expectNoRawKey();

    await pending.click();

    await expect.element(region("Relecture du brouillon")).toBeVisible();
    await expect
      .element(page.getByText("E-mail", { exact: true }))
      .toBeVisible();
    await expectText(region("Destinataires"), "Directe");
    for (const text of [
      `Message à Jordan Prospect`,
      "1 sur 2",
      "Full synthetic Update text",
    ]) {
      await expectText(region("Message"), text);
    }
    await expect.element(button("Destinataire précédent")).toBeVisible();
    await expect.element(button("Destinataire suivant")).toBeVisible();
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

    await expect
      .element(
        page.getByText(/La version 2 a été approuvée par Avery Approver/),
      )
      .toBeVisible();
    await expectText(
      region("Décision"),
      "Vous avez approuvé la version 2 pour les 2 destinataires. Toute modification exige une nouvelle décision.",
    );
    expectNoRawKey();
  });

  it("explains the approver's own drafts in French", async () => {
    const inbox = await commands.connectGoogleAccount(AVERY.userId);
    const refused = await prepareAsAvery([write(MORGAN, "Intro")], null);
    const allowed = await prepareAsAvery([write(JORDAN, "Update")], inbox);
    const screen = await openAs(
      AVERY,
      `/approvals/${refused.draft_id}`,
      i18nProvider,
    );
    await expectText(region("Décision"), "Un autre approbateur doit décider.");
    expectNoRawKey();
    await screen.unmount();
    await openAs(AVERY, `/approvals/${allowed.draft_id}`, i18nProvider);
    await expectText(region("Décision"), "Vous avez écrit ce brouillon.");

    await button("Approuver").click();

    await expect
      .element(
        page.getByText(
          /Vous avez approuvé votre propre brouillon \(version 1\) à \d\d:\d\d\.$/,
        ),
      )
      .toBeVisible();
    await expectText(
      region("Traités"),
      "Vous avez approuvé votre propre brouillon, ",
    );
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
