// @vitest-environment node
import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, expect, it } from "vitest";
import { applyMigrations, createTestDatabase } from "../mcp/testDatabase.ts";
import { captureCalendarPage } from "./calendarCapture.ts";
import { toKey } from "./calendarGuestList.ts";
import { toAccountId } from "./googleConsent.ts";
import { holdMeetingForReview } from "./matchActivity.ts";

const MIGRATION = "20270101190000";
const SALES = "sales@example.test";
const FOUNDER = "founder@example.test";
const COLLEAGUE = "colleague@example.test";
const JANE = "jane@clinic.example.test";
const JANE_ID = 401;
const JAN_4 = "2026-01-04T10:00:00Z";
const JAN_5 = "2026-01-05T10:00:00Z";

/** What capture stored for an account's private copy before copies had `is_cancelled`. */
type LegacyCopy = {
  version: string;
  privateVersion?: string;
  undatedClosures?: string;
  /** The timeline of the meeting's contact, from before the copy became private. */
  timeline?: readonly [time: string, summary: string][];
};

const OPEN = "Meeting accepted: 2027-03-05 09:00 GMT-05:00";
const CANCELLED = "Meeting cancelled: 2027-03-05 09:00 GMT-05:00";

const LEGACY_COPIES = {
  "cancelled without a date": {
    version: JAN_5,
    undatedClosures: "{cancelled}",
  },
  "cancelled without a date while it still said private": {
    version: JAN_5,
    undatedClosures: "{private}",
  },
  "cancelled with a date": { version: JAN_5, privateVersion: JAN_4 },
  "cancelled with a date, restored, and cancelled without one": {
    version: "2026-01-05T12:00:00Z",
    undatedClosures: "{cancelled}",
    timeline: [
      [JAN_4, OPEN],
      [JAN_5, CANCELLED],
    ],
  },
  "still private": { version: JAN_5 },
  "restored by a later private version": {
    version: JAN_5,
    undatedClosures: "{cancelled}",
    timeline: [
      [JAN_4, OPEN],
      [JAN_4, CANCELLED],
    ],
  },
} satisfies Record<string, LegacyCopy>;

let database: PGlite;

const toAccountKey = async (email: string) =>
  (await toAccountId(email)).slice(0, 32);

const addLegacyCopy = async (
  id: string,
  {
    version,
    privateVersion = version,
    undatedClosures = "{}",
    timeline = [],
  }: LegacyCopy,
) => {
  const meeting = await toKey(id);
  const account = await toAccountKey(SALES);
  await database.query(
    `insert into public.crm_calendar_copies
       (meeting_key, account_key, status, version, private_version, undated_closures)
     values ($1, $2, 'private', $3, $4, $5::text[])`,
    [
      meeting,
      account,
      Date.parse(version),
      Date.parse(privateVersion),
      undatedClosures,
    ],
  );
  for (const [index, [time, summary]] of timeline.entries()) {
    await database.query(
      `insert into public.crm_activity_events
         (source, channel, source_event_id, contact_id, direction, occurred_at, summary,
          actor_type, actor_id)
       values ('google_calendar', 'meeting', $1, $2, 'outbound', $3, $4, 'system', 'calendar')`,
      [[meeting, meeting, account, index].join("."), JANE_ID, time, summary],
    );
  }
};

const capture = async (payload: unknown, accountEmail: string) =>
  captureCalendarPage(
    {
      stream: {
        accountEmail,
        accountId: await toAccountId(accountEmail),
        source: "calendar",
      },
      events: [{ eventKey: "key", providerItemId: "item", payload }],
      designatedAccounts: [SALES, FOUNDER],
    },
    (text, params) => database.query(text, params),
    holdMeetingForReview,
  );

const privateEvent = (id: string) => ({
  id,
  status: "confirmed",
  visibility: "private",
  updated: "2026-01-06T10:00:00Z",
  htmlLink: "https://www.google.com/calendar/event?eid=c3ludGg",
  organizer: { email: COLLEAGUE },
  start: { dateTime: "2027-03-05T14:00:00Z", timeZone: "America/New_York" },
  end: { dateTime: "2027-03-05T14:30:00Z", timeZone: "America/New_York" },
  attendees: [SALES, FOUNDER, JANE].map((email) => ({
    email,
    responseStatus: "accepted",
  })),
});

const readStatus = async (id: string) =>
  (
    await database.query<{ status: string }>(
      "select status from public.crm_meetings where meeting_key = $1",
      [await toKey(id)],
    )
  ).rows.map(({ status }) => status);

beforeAll(async () => {
  database = await createTestDatabase({ until: MIGRATION });
  await database.exec(`
    insert into auth.users (id, email, is_sso_user) values
      ('00000000-0000-4000-8000-000000000001', '${SALES}', true),
      ('00000000-0000-4000-8000-000000000002', '${FOUNDER}', true),
      ('00000000-0000-4000-8000-000000000003', '${COLLEAGUE}', true);
    insert into public.crm_google_accounts
      (account_id, account_email, owner_sales_id, capabilities, status, connected_at)
    select encode(sha256(convert_to(email, 'UTF8')), 'hex'), email, id,
      '{https://www.googleapis.com/auth/calendar.readonly}', 'connected', now()
    from public.sales where email in ('${SALES}', '${FOUNDER}');
    insert into public.contacts (id, last_name, email_jsonb)
    values (${JANE_ID}, 'Synthetic', '[{"email": "${JANE}", "type": "Work"}]');`);
  for (const [id, copy] of Object.entries(LEGACY_COPIES)) {
    await addLegacyCopy(id, copy);
  }
  await applyMigrations(database, { from: MIGRATION });
}, 120_000);

afterAll(() => database?.close());

it.each<[keyof typeof LEGACY_COPIES, string]>([
  ["cancelled without a date", "cancelled"],
  ["cancelled without a date while it still said private", "cancelled"],
  ["cancelled with a date", "cancelled"],
  ["cancelled with a date, restored, and cancelled without one", "cancelled"],
  ["still private", "confirmed"],
  ["restored by a later private version", "confirmed"],
])(
  "ends a private meeting right when its last other copy is cancelled and one from before the upgrade was %s",
  async (id, expected) => {
    await capture(privateEvent(id), FOUNDER);
    const whileOpen = await readStatus(id);

    await capture(
      { id, status: "cancelled", updated: "2026-01-07T10:00:00Z" },
      FOUNDER,
    );

    expect(whileOpen).toEqual(["confirmed"]);
    expect(await readStatus(id)).toEqual([expected]);
  },
);
