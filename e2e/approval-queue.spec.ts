import type { Locator, Page } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { expect, test as base } from "./fixtures";

const SUPABASE_URL = process.env.VITE_SUPABASE_URL ?? "http://127.0.0.1:54341";
const AUTH_OPTIONS = {
  auth: { autoRefreshToken: false, persistSession: false },
};
const PASSWORD = "synthetic-password";
const PREPARER = "Taylor Teammate";
const APPROVER = "Avery Approver";
const REASON = "Checked the synthetic copy and the recipient list";
const EMPTY_QUEUE = "No drafts are waiting for approval";

const adminSupabase = createClient(
  SUPABASE_URL,
  process.env.SERVICE_ROLE_KEY!,
  AUTH_OPTIONS,
);

interface Member {
  id: number;
  email: string;
  client: SupabaseClient;
}

interface Message {
  contact_id: number;
  recipient_address: string;
  subject: string;
  body: string;
}

interface Draft {
  draft_id: number;
  revision_id: number;
  content_hash: string;
  messages: Message[];
}

interface Scope {
  marker: string;
  taylor: Member;
  avery: Member;
}

const unwrap = <T>({ data, error }: { data: T; error: unknown }) => {
  if (error) throw error;
  return data as NonNullable<T>;
};

const createMember = async (
  runId: string,
  email: string,
  name: string,
  app_metadata?: { crm_role: string },
): Promise<Member> => {
  const [first_name, last_name] = name.split(" ");
  const id = crypto.randomUUID();
  unwrap(await adminSupabase.from("user_invitations").insert({ user_id: id }));
  const { error } = await adminSupabase.auth.admin.createUser({
    id,
    email,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { first_name, last_name },
    app_metadata,
  });
  if (error) throw error;
  const sale = unwrap(
    await adminSupabase
      .from("sales")
      .update({ fixture_run_id: runId })
      .eq("user_id", id)
      .select("id")
      .single(),
  );
  const client = createClient(
    SUPABASE_URL,
    process.env.VITE_SB_PUBLISHABLE_KEY!,
    AUTH_OPTIONS,
  );
  const signIn = await client.auth.signInWithPassword({
    email,
    password: PASSWORD,
  });
  if (signIn.error) throw signIn.error;
  return { id: sale.id, email, client };
};

const createDrafts = async ({ marker, taylor }: Scope): Promise<Draft[]> => {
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
  const write = (
    { id, first_name }: { id: number; first_name: string },
    topic: string,
  ): Message => ({
    contact_id: id,
    recipient_address: `${first_name.toLowerCase()}-${marker}@example.invalid`,
    subject: `${topic} for ${first_name}`,
    body: `Hello ${first_name},\n\nThis is the full synthetic ${topic.toLowerCase()} text.\n\nLast line for ${first_name}.`,
  });
  const drafts: Draft[] = [];
  for (const messages of [
    [write(jordan, "Intro")],
    [write(morgan, "Follow-up")],
    [write(jordan, "Joint update"), write(morgan, "Joint update")],
  ]) {
    const draft = unwrap(
      await taylor.client
        .rpc("create_outreach_draft", {
          p_draft: { channel: "email", recipients: messages },
        })
        .single<Omit<Draft, "messages">>(),
    );
    drafts.push({ ...draft, messages });
  }
  return drafts;
};

// Drafts cannot be deleted, so resetDb leaves them behind. Each test gets its own
// fixture run instead, and members only see the drafts of their run.
const test = base.extend<{ scope: Scope; localOnly: void }>({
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

const openQueue = async (page: Page, { avery }: Scope) => {
  await page.goto("/#/approvals");
  await page.getByLabel("Email").fill(avery.email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Approvals" })).toBeVisible();
};

const section = (page: Page, name: string) =>
  page.getByRole("region", { name, exact: true });

const draftLink = (page: Page, { draft_id }: Draft) =>
  page.locator(`a[href="#/approvals/${draft_id}"]`);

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
  await openQueue(page, scope);

  const pending = section(page, "Pending");
  await expect(pending.getByRole("listitem")).toHaveCount(3);
  await expect(section(page, "Decided")).toHaveCount(0);

  for (const draft of drafts) {
    const link = pending.locator(draftLink(page, draft));
    await expect(link).toContainText(
      draft.messages.length === 1 ? "1 recipient:" : "2 recipients:",
    );
    await expect(link).toContainText("Version 1");
    await expect(link).toContainText(PREPARER);

    await openWithKeyboard(page, link);

    await expect(page).toHaveURL(new RegExp(`/#/approvals/${draft.draft_id}$`));
    await expect(
      page.getByRole("heading", { name: "Draft review" }),
    ).toBeVisible();
    await expect(page.getByText("Version 1")).toBeVisible();
    await expect(page.getByText(`Prepared by ${PREPARER}`)).toBeVisible();
    const recipients = section(page, "Recipients").getByRole("listitem");
    await expect(recipients).toHaveCount(draft.messages.length);
    for (const [index, message] of draft.messages.entries()) {
      const recipient = recipients.nth(index);
      await expect(recipient).toContainText(message.recipient_address);
      await expect(
        recipient.getByRole("heading", { name: message.subject, exact: true }),
      ).toBeVisible();
      expect(await recipient.getByRole("paragraph").innerText()).toBe(
        message.body,
      );
    }
    await expect(page.getByText("No decisions recorded yet.")).toBeVisible();

    await openWithKeyboard(
      page,
      isMobile
        ? page.getByRole("button", { name: "Back" })
        : page.getByRole("link", { name: "Back to approvals" }),
    );
    await expect(pending).toBeVisible();
  }
});

test("decided draft shows decision, version, approver and reason after reload", async ({
  page,
  scope,
}) => {
  const [draft] = await createDrafts(scope);
  await openQueue(page, scope);
  await expect(section(page, "Pending").getByRole("listitem")).toHaveCount(3);

  unwrap(
    await scope.avery.client.rpc("decide_outreach_draft", {
      p_draft_id: draft.draft_id,
      p_revision_id: draft.revision_id,
      p_content_hash: draft.content_hash,
      p_decision: "approved",
      p_reason: REASON,
    }),
  );

  const saved = unwrap(
    await adminSupabase
      .from("crm_outreach_approval_decisions")
      .select("revision_id, content_hash, decision, reason, decider_sales_id")
      .eq("draft_id", draft.draft_id),
  );
  expect(saved).toEqual([
    {
      revision_id: draft.revision_id,
      content_hash: draft.content_hash,
      decision: "approved",
      reason: REASON,
      decider_sales_id: scope.avery.id,
    },
  ]);
  const attempts = await adminSupabase
    .from("crm_delivery_attempts")
    .select("*", { count: "exact" })
    .eq("draft_id", draft.draft_id);
  expect(attempts.error).toBeNull();
  expect(attempts.count).toBe(0);

  await page.reload();
  const decided = section(page, "Decided").locator(draftLink(page, draft));
  const details = ["Approved", "Version 1", APPROVER, REASON];
  for (const text of details) await expect(decided).toContainText(text);
  await expect(section(page, "Pending").getByRole("listitem")).toHaveCount(2);
  await expect(
    section(page, "Pending").locator(draftLink(page, draft)),
  ).toHaveCount(0);

  await openWithKeyboard(page, decided);
  const history = section(page, "Decision history").getByRole("listitem");
  await expect(history).toHaveCount(1);
  for (const text of details) await expect(history).toContainText(text);
});

test("empty queue shows the no-drafts state", async ({ page, scope }) => {
  await openQueue(page, scope);

  await expect(page.getByText(EMPTY_QUEUE)).toBeVisible();
  await expect(section(page, "Decided")).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveCount(0);
});
