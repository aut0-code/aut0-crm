import { execFileSync } from "node:child_process";
import type { Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { PASSWORD, section, unwrap } from "./approvals";
import { adminSupabase, expect, test as base } from "./fixtures";

const SUPABASE_URL = process.env.VITE_SUPABASE_URL ?? "http://127.0.0.1:54341";
const LOOPBACK_HOSTS = ["127.0.0.1", "localhost"];
const { hostname: apiHost, port: apiPort } = new URL(SUPABASE_URL);
if (!LOOPBACK_HOSTS.includes(apiHost)) {
  throw new Error("reply-review only runs against a loopback Supabase");
}

// Same slots as scripts/factory-setup.sh
const laneSlot = (Number(apiPort) - 54341) / 20;
const DB_CONTAINER = `supabase_db_atomic-crm-e2e${laneSlot === 0 ? "" : `-lane-${laneSlot}`}`;

const NEEDS_MATCH = "Needs a match";
const MATCHED = "Recently matched";
const REPLIES = "Replies";

const HOLD_REPLIES = `
  insert into public.crm_match_queue (source, source_event_id, channel, direction, occurred_at, summary)
  values
    ('gmail', 'reply-' || :'marker' || '-1', 'email', 'inbound', now() - interval '1 hour',
      'Group inbox asked how onboarding works (' || :'marker' || ')'),
    ('gmail', 'reply-' || :'marker' || '-2', 'email', 'inbound', now() - interval '2 hours',
      'Group inbox asked for a call next week (' || :'marker' || ')');
`;
const DELETE_REPLIES = `
  delete from public.crm_match_queue where source_event_id like '%' || :'marker' || '%';
  delete from public.crm_activity_events where source_event_id like '%' || :'marker' || '%';
`;

interface Office {
  id: number;
  name: string;
}

interface Inbox {
  marker: string;
  email: string;
  harbor: Office;
  northside: Office;
  devonId: number;
}

// Only Gmail capture can hold a message, so the API roles cannot seed one.
const runAsOwner = (sql: string, marker: string) =>
  execFileSync(
    "docker",
    [
      ...["exec", "-i", DB_CONTAINER, "psql", "-U", "postgres"],
      ...["-v", "ON_ERROR_STOP=1", "-v", `marker=${marker}`],
    ],
    { input: sql },
  );

const test = base.extend<{ inbox: Inbox }>({
  inbox: async ({ createSales, createCompany, createContact }, cb) => {
    const marker = crypto.randomUUID().slice(0, 8);
    const email = `operator-${marker}@example.invalid`;
    const { id: salesId } = await createSales({
      first_name: "Riley",
      last_name: "Operator",
      email,
      password: PASSWORD,
    });
    const createOffice = async (label: string): Promise<Office> => {
      const name = `${label} ${marker}`;
      const { id } = await createCompany({ name, salesId });
      return { id, name };
    };
    const harbor = await createOffice("Harbor");
    const northside = await createOffice("Northside");
    const eastgate = await createOffice("Eastgate");
    const { id: devonId } = await createContact({
      first_name: "Devon",
      last_name: `Reply-${marker}`,
      company_id: eastgate.id,
      sales_id: salesId,
    });
    await cb({ marker, email, harbor, northside, devonId });
    runAsOwner(DELETE_REPLIES, marker);
  },
});

test.use({
  baseURL: process.env.PLAYWRIGHT_BASE_URL || "http://127.0.0.1:5175",
});

test.beforeEach(async ({ page, isMobile }) => {
  await page.setViewportSize(
    isMobile ? { width: 390, height: 844 } : { width: 1280, height: 800 },
  );
});

const openReplies = async (page: Page, { email }: Inbox) => {
  await page.goto("/#/replies");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(section(page, NEEDS_MATCH)).toBeVisible();
};

const row = (page: Page, name: string, summary: string) =>
  section(page, name).getByRole("listitem").filter({ hasText: summary });

const fillMatch = async (page: Page, summary: string, office: Office) => {
  const held = row(page, NEEDS_MATCH, summary);
  await held.getByRole("button", { name: "Match", exact: true }).click();
  await held.getByRole("combobox", { name: /^Practice/ }).click();
  await page.getByRole("option", { name: office.name }).click();
  await held.getByLabel(/^Reason/).fill("The sender named this office");
};

const readEvents = async (marker: string) =>
  unwrap(
    await adminSupabase
      .from("crm_activity_events")
      .select("source_event_id, contact_id, company_id, interest, deal_id")
      .like("source_event_id", `%${marker}%`)
      .order("id"),
  );

const readQueue = async () =>
  unwrap(
    await adminSupabase
      .from("crm_match_queue")
      .select("id, source_event_id, resolved_company_id")
      .order("source_event_id"),
  );

const readDeals = async () =>
  unwrap(await adminSupabase.from("deals").select("id, stage, contact_ids"));

const countRows = async (table: string) => {
  const { count, error } = await adminSupabase
    .from(table)
    .select("*", { count: "exact", head: true });
  if (error) throw error;
  return count;
};

// Drafts of other specs cannot be deleted, so the counts are compared, not expected to be zero.
const countOutbound = async () => ({
  drafts: await countRows("crm_outreach_drafts"),
  attempts: await countRows("crm_delivery_attempts"),
});

test("matches a shared-inbox reply to one practice and logs one event", async ({
  page,
  inbox,
}) => {
  const { marker, harbor } = inbox;
  runAsOwner(HOLD_REPLIES, marker);
  await openReplies(page, inbox);

  await fillMatch(page, "asked how onboarding works", harbor);
  await page.getByRole("button", { name: "Save match" }).click();
  const matched = row(page, MATCHED, "asked how onboarding works");
  await expect(matched).toBeVisible();
  await page.reload();

  await expect(
    matched.getByRole("link", { name: harbor.name }),
  ).toHaveAttribute("href", `#/companies/${harbor.id}/show`);
  await expect(matched).toContainText("Logged as activity");
  await expect(
    row(page, NEEDS_MATCH, "asked for a call next week"),
  ).toBeVisible();
  expect(await readEvents(marker)).toEqual([
    {
      source_event_id: `reply-${marker}-1`,
      contact_id: null,
      company_id: harbor.id,
      interest: null,
      deal_id: null,
    },
  ]);
  expect(await readQueue()).toMatchObject([
    { source_event_id: `reply-${marker}-1`, resolved_company_id: harbor.id },
    { source_event_id: `reply-${marker}-2`, resolved_company_id: null },
  ]);
  expect(await readDeals()).toEqual([]);
});

test("refuses a second match to another practice", async ({ page, inbox }) => {
  const { marker, email, harbor, northside } = inbox;
  runAsOwner(HOLD_REPLIES, marker);
  await openReplies(page, inbox);
  await fillMatch(page, "asked how onboarding works", northside);
  const teammate = createClient(
    SUPABASE_URL,
    process.env.VITE_SB_PUBLISHABLE_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } },
  );
  const signIn = await teammate.auth.signInWithPassword({
    email,
    password: PASSWORD,
  });
  if (signIn.error) throw signIn.error;
  const [{ id }] = await readQueue();
  unwrap(
    await teammate.rpc("resolve_crm_match", {
      p_item_id: id,
      p_contact_id: null,
      p_company_id: harbor.id,
      p_reason: "The sender named Harbor",
    }),
  );

  await page.getByRole("button", { name: "Save match" }).click();

  await expect(page.getByRole("alert")).toContainText(
    "A teammate already matched this reply to another record.",
  );
  await page.getByRole("button", { name: "Reload replies" }).click();
  await expect(
    row(page, MATCHED, "asked how onboarding works").getByRole("link", {
      name: harbor.name,
    }),
  ).toBeVisible();
  expect(await readEvents(marker)).toMatchObject([
    { source_event_id: `reply-${marker}-1`, company_id: harbor.id },
  ]);
  expect(await readDeals()).toEqual([]);
});

test("shows nothing to match when no reply is held", async ({
  page,
  inbox,
}) => {
  await openReplies(page, inbox);

  await expect(section(page, NEEDS_MATCH)).toContainText(
    "No replies need a match.",
  );
  await expect(section(page, NEEDS_MATCH).getByRole("button")).toHaveCount(0);
  expect(await readQueue()).toEqual([]);
});

test("records interest once when the first response is lost", async ({
  page,
  inbox,
}) => {
  const { marker, devonId } = inbox;
  const summary = `Devon said thanks for the update (${marker})`;
  unwrap(
    await adminSupabase.rpc("log_crm_activity", {
      p_event: {
        source: "verify",
        source_event_id: `routine-${marker}`,
        channel: "email",
        direction: "inbound",
        occurred_at: new Date().toISOString(),
        summary,
        contact_id: devonId,
      },
    }),
  );
  const outboundBefore = await countOutbound();
  await openReplies(page, inbox);
  const reply = row(page, REPLIES, summary);
  await expect(reply).toContainText("Logged as activity");
  await page.route(
    "**/rest/v1/rpc/log_crm_interest",
    async (route) => {
      await route.fetch();
      await route.abort("failed");
    },
    { times: 1 },
  );

  await reply.getByRole("button", { name: "Mark interested" }).click();
  await expect(reply.getByRole("alert")).toContainText(
    "The interest could not be confirmed.",
  );
  const [committed] = await readEvents(marker);
  expect(committed.interest).toBe("expressed");
  await reply.getByRole("button", { name: "Retry" }).click();
  await expect(reply.getByText("Interested", { exact: true })).toBeVisible();
  await page.reload();

  const deals = await readDeals();
  expect(deals).toEqual([
    { id: committed.deal_id, stage: "initial", contact_ids: [devonId] },
  ]);
  await expect(reply.getByText("Interested", { exact: true })).toBeVisible();
  await expect(
    reply.getByRole("link", { name: "Initial agreement" }),
  ).toHaveAttribute("href", `#/deals/${committed.deal_id}/show`);
  await expect(reply.getByRole("link", { name: "Evidence" })).toHaveAttribute(
    "href",
    `#/contacts/${devonId}/show`,
  );
  await expect(reply.getByRole("button")).toHaveCount(0);
  expect(await readEvents(marker)).toEqual([committed]);
  expect(await countOutbound()).toEqual(outboundBefore);
});
