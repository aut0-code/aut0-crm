import { execFileSync } from "node:child_process";
import type { Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import {
  buildItems,
  daysAfter,
  findSentinels,
  HELD_SUBJECT,
  PASSWORD,
  REPLY_SUBJECT,
  SALES_ACCOUNT,
  type ReplayAnswer,
} from "../scripts/fixtures/googleReplay";
import { section, unwrap } from "./approvals";
import { adminSupabase, expect, test as base } from "./fixtures";

const SUPABASE_URL = process.env.VITE_SUPABASE_URL ?? "http://127.0.0.1:54341";
const LOOPBACK_HOSTS = ["127.0.0.1", "localhost"];
const { hostname: apiHost, port: apiPort } = new URL(SUPABASE_URL);
if (!LOOPBACK_HOSTS.includes(apiHost)) {
  throw new Error("googleCapture only runs against a loopback Supabase");
}

// Same slots as scripts/factory-setup.sh
const laneSlot = (Number(apiPort) - 54341) / 20;
const DB_CONTAINER = `supabase_db_atomic-crm-e2e${laneSlot === 0 ? "" : `-lane-${laneSlot}`}`;
const DUMP_LIMIT = 256 * 1024 * 1024;
const FUNCTION_BOOT_TIMEOUT = 30_000;

const CLEAR_CAPTURE = `
  delete from public.crm_match_queue;
  delete from public.crm_activity_events;
  delete from public.deals;
  delete from crm_private.gmail_message_copies;
  delete from crm_private.gmail_held_participants;
  delete from public.crm_meetings;
  delete from public.crm_calendar_copies;
  delete from crm_private.calendar_guest_lists;
  delete from public.crm_google_sync_cursors;
  delete from vault.secrets where name like 'crm\\_google\\_%';
`;
const READ_CAPTURE = `
  select jsonb_build_object(
    'events', (select jsonb_agg(event order by id) from public.crm_activity_events event),
    'participants', (select jsonb_agg(person order by event_id, contact_id, sales_id)
      from public.crm_activity_participants person),
    'queue', (select jsonb_agg(item order by id) from public.crm_match_queue item),
    'deals', (select jsonb_agg(deal order by id) from public.deals deal),
    'emails', (select jsonb_agg(copy order by copy_key) from crm_private.gmail_message_copies copy),
    'meetings', (select jsonb_agg(copy order by status, meeting_key) from public.crm_calendar_copies copy)
  );
`;

interface Lane {
  marker: string;
  at: string;
  jordanId: number;
  doctorIds: number[];
}

const inDatabase = (tool: "psql" | "pg_dump", args: string[], input = "") =>
  execFileSync(
    "docker",
    ["exec", "-i", DB_CONTAINER, tool, "-U", "postgres", ...args],
    { input, encoding: "utf8", maxBuffer: DUMP_LIMIT },
  );

const runAsOwner = (sql: string) =>
  inDatabase("psql", ["-tA", "-v", "ON_ERROR_STOP=1"], sql);

const readCaptureAsOwner = () => JSON.parse(runAsOwner(READ_CAPTURE));

const replay = ({ marker, at }: Lane, ...options: string[]): ReplayAnswer =>
  JSON.parse(
    execFileSync(
      process.execPath,
      [
        "--env-file=.env.e2e",
        "scripts/fixtures/googleReplay.ts",
        marker,
        at,
        ...options,
      ],
      { encoding: "utf8" },
    ),
  );

const test = base.extend<{ lane: Lane }>({
  lane: async ({ createSales, createCompany, createContact }, cb) => {
    runAsOwner(CLEAR_CAPTURE);
    const marker = crypto.randomUUID().slice(0, 8);
    const createMember = (
      role: string,
      first_name: string,
      app_metadata?: { crm_role: string },
    ) =>
      createSales({
        first_name,
        last_name: `Member-${marker}`,
        email: `${role}-${marker}@example.invalid`,
        password: PASSWORD,
        app_metadata,
      });
    const { id: salesId } = await createMember("approver", "Avery", {
      crm_role: "approver",
    });
    await createMember("ordinary", "Olive");
    const { id: companyId } = await createCompany({
      name: `Harbor ${marker}`,
      salesId,
    });
    const createPerson = async (
      first_name: string,
      mailbox: string,
      notes: { text: string }[] = [],
    ): Promise<number> => {
      const { id } = await createContact({
        first_name,
        last_name: `Capture-${marker}`,
        company_id: companyId,
        sales_id: salesId,
        notes,
      });
      const { error } = await adminSupabase.from("contact_channels").insert({
        contact_id: id,
        kind: "email",
        value: `${mailbox}-${marker}@example.invalid`,
      });
      if (error) throw error;
      return id;
    };
    await cb({
      marker,
      at: new Date().toISOString(),
      // Today shows its cards only once the workspace has a note.
      jordanId: await createPerson("Jordan", "jordan", [
        { text: "Synthetic note" },
      ]),
      doctorIds: [
        await createPerson("Blake", "group"),
        await createPerson("Casey", "group"),
      ],
    });
    runAsOwner(CLEAR_CAPTURE);
  },
});

// Simulated consent returns only to this address.
test.use({
  baseURL: process.env.PLAYWRIGHT_BASE_URL || "http://127.0.0.1:5175",
});

test.beforeEach(async ({ page, isMobile }) => {
  test.slow();
  await page.setViewportSize(
    isMobile ? { width: 390, height: 844 } : { width: 1280, height: 800 },
  );
});

const signInAsApprover = async (page: Page, { marker }: Lane) => {
  await page.goto("/#/settings");
  await page.getByLabel("Email").fill(`approver-${marker}@example.invalid`);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(salesAccount(page)).toBeVisible({
    timeout: FUNCTION_BOOT_TIMEOUT,
  });
};

const salesAccount = (page: Page) =>
  page.getByRole("listitem").filter({ hasText: SALES_ACCOUNT });

const connectGoogle = async (page: Page) => {
  await page.getByRole("button", { name: `Connect ${SALES_ACCOUNT}` }).click();
  await page.getByRole("link", { name: "Allow" }).click();
  await expect(
    salesAccount(page).getByText("Connected", { exact: true }),
  ).toBeVisible();
};

const readTimeline = async ({ marker }: Lane, contactIds: number[]) => {
  const member = createClient(
    SUPABASE_URL,
    process.env.VITE_SB_PUBLISHABLE_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } },
  );
  const { error } = await member.auth.signInWithPassword({
    email: `ordinary-${marker}@example.invalid`,
    password: PASSWORD,
  });
  if (error) throw error;
  return unwrap(
    await member
      .from("contact_timeline")
      .select("entry_kind, direction, subject, summary, interest")
      .in("contact_id", contactIds)
      .in("entry_kind", ["email", "meeting"])
      .order("occurred_at"),
  );
};

const completed = (items: number, source: string) => ({
  source,
  outcome: "completed",
  items,
});

const failed = (source: string) => ({
  source,
  outcome: "failed",
  items: 0,
  errorCode: "disconnected",
});

test("replays a thread, a meeting update and a shared address once each", async ({
  page,
  isMobile,
  lane,
}) => {
  const { at, jordanId, doctorIds } = lane;
  const firstDay = daysAfter(at, 2);
  const movedDay = daysAfter(at, 3);
  await signInAsApprover(page, lane);
  await connectGoogle(page);

  const first = replay(lane);
  const saved = readCaptureAsOwner();
  const second = replay(lane);

  expect(first).toEqual({
    status: 200,
    code: null,
    reports: [completed(4, "gmail"), completed(3, "calendar")],
    providerReads: 2,
  });
  expect(second).toEqual(first);
  expect(readCaptureAsOwner()).toEqual(saved);
  const timeline = [
    {
      entry_kind: "email",
      direction: "outbound",
      subject: null,
      summary: "Sent a sales email",
      interest: null,
    },
    {
      entry_kind: "email",
      direction: "inbound",
      subject: REPLY_SUBJECT,
      summary: "Received a reply in a sales email thread",
      interest: null,
    },
    {
      entry_kind: "meeting",
      direction: "outbound",
      subject: null,
      summary: expect.stringContaining(`Meeting accepted: ${firstDay} 14:00`),
      interest: "meeting_accepted",
    },
    {
      entry_kind: "meeting",
      direction: "outbound",
      subject: null,
      summary: expect.stringContaining(`Meeting accepted: ${movedDay} 14:00`),
      interest: null,
    },
  ];
  expect(await readTimeline(lane, [jordanId])).toEqual(timeline);
  expect(await readTimeline(lane, doctorIds)).toEqual([]);
  expect(saved.queue).toEqual([
    expect.objectContaining({
      direction: "inbound",
      subject: HELD_SUBJECT,
      resolved_at: null,
    }),
  ]);
  expect(saved.meetings).toEqual([
    expect.objectContaining({ status: "open" }),
    expect.objectContaining({ status: "private" }),
  ]);

  await page.goto("/#/replies");
  const held = section(page, "Needs a match").getByRole("listitem");
  const replies = section(page, "Replies").getByRole("listitem");
  await expect(held).toHaveCount(1);
  await expect(held).toContainText(`${HELD_SUBJECT}. Received a sales email`);
  await expect(replies).toHaveCount(1);
  await expect(replies).toContainText(`Jordan Capture-${lane.marker}`);
  await expect(replies).toContainText(
    `${REPLY_SUBJECT}. Received a reply in a sales email thread`,
  );
  await page.goto(`/#/contacts/${jordanId}/show`);
  const entries = page.locator("[data-region=timeline]").getByRole("listitem");
  const withSubject = entries.filter({ hasText: REPLY_SUBJECT });
  await expect(withSubject).toContainText(
    `${REPLY_SUBJECT}. Received a reply in a sales email thread`,
  );
  await expect(withSubject.getByText(REPLY_SUBJECT, { exact: true })).toHaveCSS(
    "font-weight",
    "500",
  );
  await expect(
    entries.getByText("Sent a sales email", { exact: true }),
  ).toBeVisible();
  expect(findSentinels(lane.marker, await page.content())).toEqual([]);
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth <=
        document.documentElement.clientWidth,
    ),
  ).toBe(true);
  await page.goto("/#/");
  await expect(page.getByText("2 replies to review")).toBeVisible();
  if (!isMobile) {
    await expect(
      page.locator("[data-region=interested-replies]"),
    ).toContainText(`Meeting accepted: ${firstDay} 14:00`);
  }

  expect(replay(lane, "--late").reports).toEqual([
    completed(5, "gmail"),
    completed(4, "calendar"),
  ]);
  const late = await readTimeline(lane, [jordanId]);
  expect(late).toHaveLength(timeline.length + 2);
  expect(late).toEqual(
    expect.arrayContaining([
      ...timeline,
      expect.objectContaining({
        direction: "inbound",
        subject: null,
        summary: "Received a sales email",
      }),
      expect.objectContaining({
        direction: "outbound",
        summary: expect.stringContaining(daysAfter(at, 5)),
      }),
    ]),
  );
});

test("captures nothing after a disconnect and stores no private detail", async ({
  page,
  lane,
}) => {
  const { marker, at, jordanId } = lane;
  await signInAsApprover(page, lane);
  await connectGoogle(page);
  replay(lane);
  const saved = readCaptureAsOwner();
  await page
    .getByRole("button", { name: `Disconnect ${SALES_ACCOUNT}` })
    .click();
  const disconnected = salesAccount(page).getByText("Disconnected", {
    exact: true,
  });
  await expect(disconnected).toBeVisible();

  const refused = replay(lane, "--late");
  const repeated = replay(lane, "--late");

  expect(refused).toEqual({
    status: 200,
    code: null,
    reports: [failed("gmail"), failed("calendar")],
    providerReads: 0,
  });
  expect(repeated.providerReads).toBe(0);
  expect(repeated.reports.map(({ outcome }) => outcome)).toEqual([
    "skipped",
    "skipped",
  ]);
  expect(readCaptureAsOwner()).toEqual(saved);
  expect(saved.events).toHaveLength(4);

  const sent = JSON.stringify(buildItems({ marker, at, isLate: true }));
  expect(findSentinels(marker, sent)).not.toEqual([]);
  const jordan = page.getByText(`Jordan Capture-${marker}`).first();
  const screens = [
    { path: "/#/settings", loaded: disconnected },
    { path: "/#/", loaded: page.getByText("2 replies to review") },
    { path: "/#/replies", loaded: section(page, "Replies").getByRole("link") },
    { path: `/#/contacts/${jordanId}/show`, loaded: jordan },
  ];
  for (const { path, loaded } of screens) {
    await page.goto(path);
    await expect(loaded.first()).toBeVisible();
    expect(findSentinels(marker, await page.content())).toEqual([]);
  }
  const dump = inDatabase("pg_dump", ["--data-only", "postgres"]);
  expect(dump).toContain(`Capture-${marker}`);
  expect(findSentinels(marker, dump)).toEqual([]);
});

test("refuses an ordinary member and reads nothing for an account that was never connected", async ({
  page,
  lane,
}) => {
  const empty = readCaptureAsOwner();

  expect(replay(lane, "--as-member")).toEqual({
    status: 403,
    code: "approval_forbidden",
    reports: [],
    providerReads: 0,
  });
  expect(replay(lane)).toEqual({
    status: 200,
    code: null,
    reports: [failed("gmail"), failed("calendar")],
    providerReads: 0,
  });
  expect(readCaptureAsOwner()).toEqual(empty);
  expect(Object.values(empty)).toEqual(Array(6).fill(null));

  await signInAsApprover(page, lane);
  await page.goto("/#/replies");
  await expect(section(page, "Needs a match")).toContainText(
    "No replies need a match.",
  );
});
