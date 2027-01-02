// @vitest-environment node
import type { PGlite } from "@electric-sql/pglite";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { createTestDatabase } from "../mcp/testDatabase.ts";
import { captureCalendarPage } from "./calendarCapture.ts";
import { toAccountId } from "./googleConsent.ts";
import { holdMeetingForReview } from "./matchActivity.ts";

const OWNER = "00000000-0000-4000-8000-000000000001";
const TEAMMATE = "00000000-0000-4000-8000-000000000002";
const RUN_MEMBER = "00000000-0000-4000-8000-000000000003";
const DISABLED = "00000000-0000-4000-8000-000000000004";
const NON_MEMBER = "00000000-0000-4000-8000-000000000005";
const AGENT = "00000000-0000-4000-8000-000000000006";
const RUN = "synthetic-run";

const PROSPECT = 101;
const UNKNOWN_GUEST = 102;
const BUSY = 103;
const RUN_PROSPECT = 104;
const CONTACT = 201;
const RUN_CONTACT = 202;
const KEPT_CONTACT = 203;

const TABLES = ["crm_meetings", "crm_meeting_guests"];
const PATIENT_TEXT = "Patient name: Synthetic Person";

const memberId = (userId: string) =>
  `(select id from public.sales where user_id = '${userId}')`;

const addMeeting = (
  id: number,
  kind: string,
  {
    owner = OWNER,
    run,
    guest,
  }: { owner?: string; run?: string; guest?: [string, string | number] } = {},
) => {
  const marker = run ? `'${run}'` : "null";
  const [title, side] =
    kind === "busy" ? ["null", "null"] : ["'Intro call'", "'ours'"];
  return `
    insert into public.crm_meetings (
      id, meeting_key, kind, title, starts_at, ends_at, time_zone, status, owner_sales_id, organizer_side, fixture_run_id
    ) overriding system value values (
      ${id}, lpad('${id}', 32, '0'), '${kind}', ${title}, '2027-01-04T15:00Z', '2027-01-04T15:30Z',
      'America/New_York', 'confirmed', ${memberId(owner)}, ${side}, ${marker}
    );
    ${guest ? `insert into public.crm_meeting_guests (meeting_id, ${guest[0]}, response, fixture_run_id) values (${id}, '${guest[1]}', 'needsAction', ${marker});` : ""}
  `;
};

const addGuest = (meeting: number, contact: number, response: string) => `
  insert into public.crm_meeting_guests (meeting_id, contact_id, response)
  values (${meeting}, ${contact}, '${response}');`;

let database: PGlite;

const rowsOf = async (sql: string) =>
  (await database.query<Record<string, unknown>>(sql)).rows;

const errorOf = async (sql: string) => {
  await database.exec("savepoint attempt");
  const error = await database.exec(sql).then(
    () => ({ code: "no error" }),
    ({ code, message, detail, hint }) => ({ code, message, detail, hint }),
  );
  await database.exec("rollback to savepoint attempt");
  return error;
};

const codeOf = async (sql: string) => (await errorOf(sql)).code;

const become = async (
  role: string,
  userId?: string,
  appMetadata: Record<string, string> = {},
) => {
  await database.exec("reset role");
  await database.query("select set_config('request.jwt.claims', $1, true)", [
    JSON.stringify({ role, sub: userId, app_metadata: appMetadata }),
  ]);
  await database.exec(`set local role ${role}`);
};

const seenBy = async (userId: string) => {
  await become("authenticated", userId);
  const meetings = await rowsOf(
    "select id from public.crm_meetings order by 1",
  );
  const guests = await rowsOf(
    "select meeting_id as id from public.crm_meeting_guests order by 1",
  );
  return {
    meetings: meetings.map(({ id }) => id),
    guests: guests.map(({ id }) => id),
  };
};

beforeAll(async () => {
  database = await createTestDatabase();
  const users = [OWNER, TEAMMATE, RUN_MEMBER, DISABLED, NON_MEMBER, AGENT];
  await database.exec(`
    insert into public.fixture_runs (run_id) values ('${RUN}');
    insert into auth.users (id, email, is_sso_user) values
      ${users.map((id, index) => `('${id}', 'user-${index}@example.test', true)`).join(", ")};
    update auth.users set raw_app_meta_data = '{"crm_role": "agent"}' where id = '${AGENT}';
    delete from public.sales where user_id = '${NON_MEMBER}';
    update public.sales set disabled = true where user_id = '${DISABLED}';
    update public.sales set fixture_run_id = '${RUN}' where user_id = '${RUN_MEMBER}';
    insert into public.contacts (id, last_name, fixture_run_id) values
      (${CONTACT}, 'Provider', null), (${RUN_CONTACT}, 'Provider', '${RUN}'), (${KEPT_CONTACT}, 'Provider', null);
    ${addMeeting(PROSPECT, "prospect", { guest: ["contact_id", CONTACT] })}
    ${addMeeting(UNKNOWN_GUEST, "unknown_guest", { guest: ["email", "visitor@example.test"] })}
    ${addMeeting(BUSY, "busy")}
    ${addMeeting(RUN_PROSPECT, "prospect", { owner: RUN_MEMBER, run: RUN, guest: ["contact_id", RUN_CONTACT] })}
    alter table public.crm_meetings alter column id restart with 1001;
  `);
}, 60_000);

afterAll(() => database?.close());

beforeEach(() => database.exec("begin"));

afterEach(() => database.exec("rollback"));

describe("meeting access", () => {
  it("members read the team's prospect meetings", async () => {
    expect(await seenBy(TEAMMATE)).toEqual({
      meetings: [PROSPECT],
      guests: [PROSPECT],
    });
    expect(await seenBy(RUN_MEMBER)).toEqual({
      meetings: [RUN_PROSPECT],
      guests: [RUN_PROSPECT],
    });
    for (const outsider of [DISABLED, NON_MEMBER])
      expect(await seenBy(outsider)).toEqual({ meetings: [], guests: [] });
    await become("anon");
    for (const table of TABLES)
      expect(await codeOf(`select 1 from public.${table}`)).toBe("42501");
  });

  it("only the owner reads a meeting with an unknown guest and its guest rows", async () => {
    expect(await seenBy(OWNER)).toEqual({
      meetings: [PROSPECT, UNKNOWN_GUEST, BUSY],
      guests: [PROSPECT, UNKNOWN_GUEST],
    });

    const teammate = await seenBy(TEAMMATE);

    expect(teammate.meetings).not.toContain(UNKNOWN_GUEST);
    expect(teammate.meetings).not.toContain(BUSY);
    expect(teammate.guests).not.toContain(UNKNOWN_GUEST);
  });

  it("grants anon, authenticated and service_role no write on either table", async () => {
    for (const role of ["anon", "authenticated", "service_role"]) {
      await become(role, role === "authenticated" ? OWNER : undefined);
      for (const table of TABLES)
        for (const write of [
          `insert into public.${table} default values`,
          `update public.${table} set fixture_run_id = null`,
          `delete from public.${table}`,
          `truncate public.${table} cascade`,
        ])
          expect({ role, write, code: await codeOf(write) }).toEqual({
            role,
            write,
            code: "42501",
          });
    }
    for (const table of TABLES) {
      expect(await codeOf(`select * from public.${table}`)).toBe("42501");
      expect(await codeOf(`select fixture_run_id from public.${table}`)).toBe(
        "no error",
      );
    }
  });
});

describe("meeting records", () => {
  it.each([
    ["a title with a patient name", `title = '${PATIENT_TEXT}'`],
    ["a title on two lines", "title = E'Intro\\ncall'"],
    [
      "a link that only looks like Meet",
      "meet_url = 'https://meet.google.com.example.test/abc'",
    ],
    [
      "a Meet link with a query",
      "meet_url = 'https://meet.google.com/abc?pin=1'",
    ],
    [
      "a calendar link to another page",
      "calendar_url = 'https://calendar.google.com/calendar/ical/x'",
    ],
    ["an end before the start", "ends_at = starts_at - interval '1 minute'"],
    ["an all-day meeting with a time zone", "is_all_day = true"],
    ["an outcome without its time", "outcome = 'went_well'"],
    ["a busy block that keeps its title", "kind = 'busy'"],
  ])("refuses %s", async (_name, change) => {
    expect(
      await codeOf(
        `update public.crm_meetings set ${change} where id = ${PROSPECT}`,
      ),
    ).toBe("23514");
  });

  it("keeps Meet and Calendar links and an all-day meeting", async () => {
    const meetUrl = "https://meet.google.com/abc-defg-hij";
    const calendarUrl = `https://calendar.google.com/calendar/event?eid=${"a".repeat(1024)}==`;

    const rows = await rowsOf(`
      update public.crm_meetings
      set meet_url = '${meetUrl}', calendar_url = '${calendarUrl}', is_all_day = true, time_zone = null
      where id = ${PROSPECT} returning meet_url, calendar_url, is_all_day`);

    expect(rows).toEqual([
      { meet_url: meetUrl, calendar_url: calendarUrl, is_all_day: true },
    ]);
  });

  it("refuses a guest on a busy block and a second record for one meeting key", async () => {
    expect(await codeOf(addGuest(BUSY, CONTACT, "accepted"))).toBe("23514");
    expect(
      await codeOf(
        `update public.crm_meeting_guests set meeting_id = ${BUSY} where meeting_id = ${PROSPECT}`,
      ),
    ).toBe("23514");
    expect(
      await codeOf(
        `update public.crm_meetings set meeting_key = lpad('${BUSY}', 32, '0') where id = ${PROSPECT}`,
      ),
    ).toBe("23505");
  });
});

describe("meeting outcomes", () => {
  const setOutcome = (
    meeting: number,
    outcome = "'went_well'",
    note = "null",
  ) =>
    `select outcome, outcome_note, outcome_sales_id, outcome_at is not null as is_dated
     from public.set_meeting_outcome(${meeting}, ${outcome}, ${note})`;
  const salesIdOf = async (userId: string) =>
    (await rowsOf(`select id from public.sales where user_id = '${userId}'`))[0]
      .id;

  it("sets the outcome only through set_meeting_outcome for a visible meeting", async () => {
    const teammateId = await salesIdOf(TEAMMATE);
    const ownerId = await salesIdOf(OWNER);

    await become("authenticated", TEAMMATE);
    expect(
      await rowsOf(
        setOutcome(PROSPECT, "'no_decision'", "'  Wants pricing first. '"),
      ),
    ).toEqual([
      {
        outcome: "no_decision",
        outcome_note: "Wants pricing first.",
        outcome_sales_id: teammateId,
        is_dated: true,
      },
    ]);
    for (const hidden of [UNKNOWN_GUEST, BUSY, RUN_PROSPECT, 999])
      expect(await errorOf(setOutcome(hidden))).toMatchObject({
        code: "P0002",
        hint: "crm_meeting_not_found",
      });

    await become("authenticated", OWNER);
    expect(await rowsOf(setOutcome(UNKNOWN_GUEST))).toEqual([
      {
        outcome: "went_well",
        outcome_note: null,
        outcome_sales_id: ownerId,
        is_dated: true,
      },
    ]);
    expect(await errorOf(setOutcome(BUSY))).toMatchObject({
      code: "22023",
      hint: "crm_meeting_busy",
    });
  });

  it("refuses an unknown outcome or a sensitive note without repeating it", async () => {
    await become("authenticated", OWNER);

    for (const call of [
      setOutcome(PROSPECT, "'rescheduled'"),
      setOutcome(PROSPECT, "null"),
      setOutcome(PROSPECT, "'went_well'", `'${PATIENT_TEXT}'`),
    ]) {
      const error = await errorOf(call);

      expect(error).toMatchObject({
        code: "22023",
        message: "invalid meeting outcome",
        hint: "crm_meeting_outcome_invalid",
      });
      expect(JSON.stringify(error)).not.toMatch(/Synthetic Person|rescheduled/);
    }
  });

  it("refuses everyone but an active person on the team", async () => {
    for (const caller of [NON_MEMBER, DISABLED, AGENT]) {
      await become("authenticated", caller);
      expect(await codeOf(setOutcome(PROSPECT))).toBe("42501");
    }
    for (const claim of ["actor_type", "crm_role"]) {
      await become("authenticated", OWNER, { [claim]: "agent" });
      expect(await codeOf(setOutcome(PROSPECT))).toBe("42501");
    }
    for (const role of ["anon", "service_role"]) {
      await become(role);
      expect(await codeOf(setOutcome(PROSPECT))).toBe("42501");
    }
  });
});

describe("merging contacts", () => {
  const SHARED = 301;
  const KEPT_ANSWER = 302;
  const HIDDEN = 303;

  it("merging two contacts leaves each meeting one guest row for the kept contact", async () => {
    await database.exec(`
      ${addMeeting(SHARED, "prospect")}
      ${addGuest(SHARED, CONTACT, "accepted")} ${addGuest(SHARED, KEPT_CONTACT, "needsAction")}
      ${addMeeting(KEPT_ANSWER, "prospect")}
      ${addGuest(KEPT_ANSWER, CONTACT, "declined")} ${addGuest(KEPT_ANSWER, KEPT_CONTACT, "tentative")}
      ${addMeeting(HIDDEN, "unknown_guest")} ${addGuest(HIDDEN, CONTACT, "tentative")}`);
    await become("authenticated", TEAMMATE);

    await database.exec(
      `select public.merge_contacts(${CONTACT}, ${KEPT_CONTACT})`,
    );

    await database.exec("reset role");
    expect(
      await rowsOf(
        "select meeting_id, contact_id, response from public.crm_meeting_guests where contact_id is not null and fixture_run_id is null order by 1",
      ),
    ).toEqual([
      {
        meeting_id: PROSPECT,
        contact_id: KEPT_CONTACT,
        response: "needsAction",
      },
      { meeting_id: SHARED, contact_id: KEPT_CONTACT, response: "accepted" },
      {
        meeting_id: KEPT_ANSWER,
        contact_id: KEPT_CONTACT,
        response: "tentative",
      },
      { meeting_id: HIDDEN, contact_id: KEPT_CONTACT, response: "tentative" },
    ]);
  });

  it("refuses to move guests for a caller outside the contacts' scope and keeps them when a contact meets itself", async () => {
    const move = (loser: number, winner: number) =>
      `select crm_private.move_meeting_guests(${loser}, ${winner})`;

    await become("authenticated", OWNER);
    expect(await codeOf(move(CONTACT, RUN_CONTACT))).toBe("42501");
    await become("authenticated", RUN_MEMBER);
    expect(await codeOf(move(CONTACT, KEPT_CONTACT))).toBe("42501");
    await become("authenticated", NON_MEMBER);
    expect(await codeOf(move(CONTACT, KEPT_CONTACT))).toBe("42501");
    await become("anon");
    expect(await codeOf(move(CONTACT, KEPT_CONTACT))).toBe("42501");

    await become("authenticated", OWNER);
    await database.exec(move(CONTACT, CONTACT));
    expect((await seenBy(OWNER)).guests).toContain(PROSPECT);
  });
});

describe("capture", () => {
  const SALES = "sales@example.test";
  const FOUNDER = "founder@example.test";
  const COLLEAGUE = "user-1@example.test";
  const JANE = "jane@clinic.example.test";
  const FRONT_DESK = "frontdesk@clinic.example.test";
  const SECOND_DESK = "second@clinic.example.test";
  const STRANGER = "stranger@elsewhere.example.test";
  const JANE_ID = 401;
  const MARKER = "SYNTH-SENSITIVE";
  const MEET_URL = "https://meet.google.com/abc-defg-hij";
  const CALENDAR_URL = "https://calendar.google.com/calendar/event?eid=c3ludGg";

  type Fields = Record<string, unknown> & { guests?: Record<string, string> };

  const event = ({
    guests = { [JANE]: "needsAction" },
    day = "2027-03-05",
    organizer = SALES,
    ...overrides
  }: Fields = {}) => ({
    id: "synthetic-event",
    status: "confirmed",
    updated: "2026-01-05T10:00:00Z",
    htmlLink: "https://www.google.com/calendar/event?eid=c3ludGg",
    summary: "Intro call",
    organizer: { email: organizer },
    start: { dateTime: `${day}T14:00:00Z`, timeZone: "America/New_York" },
    end: { dateTime: `${day}T14:30:00Z`, timeZone: "America/New_York" },
    attendees: Object.entries(guests).map(([email, responseStatus]) => ({
      email,
      responseStatus,
    })),
    ...overrides,
  });

  const cancelled = (updated: string, fields: Fields = {}) => ({
    id: "synthetic-event",
    status: "cancelled",
    updated,
    ...fields,
  });

  const capture = async (payloads: unknown[], accountEmail = SALES) =>
    captureCalendarPage(
      {
        stream: {
          accountEmail,
          accountId: await toAccountId(accountEmail),
          source: "calendar",
        },
        events: payloads.map((payload, index) => ({
          eventKey: `key-${index}`,
          providerItemId: `item-${index}`,
          payload,
        })),
        designatedAccounts: [SALES, FOUNDER],
      },
      (text, params) => database.query(text, params),
      holdMeetingForReview,
    );

  const readMeetings = () =>
    rowsOf(
      `select kind, title, starts_at, ends_at, is_all_day, time_zone, status, meet_url, calendar_url,
         owner_sales_id, organizer_side, outcome
       from public.crm_meetings where id not in (${[PROSPECT, UNKNOWN_GUEST, BUSY, RUN_PROSPECT]})
       order by id`,
    );

  const readGuests = () =>
    rowsOf(
      `select meeting.title, guest.contact_id, guest.sales_id, guest.email, guest.response
       from public.crm_meeting_guests as guest
       join public.crm_meetings as meeting on meeting.id = guest.meeting_id
       where meeting.id not in (${[PROSPECT, UNKNOWN_GUEST, BUSY, RUN_PROSPECT]})
       order by meeting.id, guest.contact_id, guest.sales_id, guest.email`,
    );

  const readRecord = async () => {
    const rows = await rowsOf(
      `select * from public.crm_meetings where id not in (${[PROSPECT, UNKNOWN_GUEST, BUSY, RUN_PROSPECT]})`,
    );
    expect(rows).toHaveLength(1);
    return rows[0];
  };

  const expireAddresses = () =>
    database.exec(
      "update public.crm_meeting_guests set created_at = now() - interval '31 days' where email is not null",
    );

  const addContact = (id: number, email: string) =>
    database.exec(
      `insert into public.contacts (id, last_name, email_jsonb)
       values (${id}, 'Synthetic', '[{"email": "${email}", "type": "Work"}]')`,
    );

  let salesId: unknown;
  let founderId: unknown;
  let colleagueId: unknown;

  beforeEach(async () => {
    await database.exec(`
      insert into auth.users (id, email, is_sso_user) values
        ('00000000-0000-4000-8000-000000000011', '${SALES}', true),
        ('00000000-0000-4000-8000-000000000012', '${FOUNDER}', true);
      insert into public.companies (id, name, logo) values (501, 'Synthetic Clinic', '{}');
      insert into public.contact_channels (company_id, kind, value) values
        (501, 'email', '${FRONT_DESK}'), (501, 'email', '${SECOND_DESK}');
      insert into public.crm_google_accounts
        (account_id, account_email, owner_sales_id, capabilities, status, connected_at)
      select encode(sha256(convert_to(email, 'UTF8')), 'hex'), email, id,
        '{https://www.googleapis.com/auth/calendar.readonly}', 'connected', now()
      from public.sales where email in ('${SALES}', '${FOUNDER}');`);
    await addContact(JANE_ID, JANE);
    const members = new Map(
      (await rowsOf("select email, id from public.sales")).map(
        ({ email, id }) => [email, id],
      ),
    );
    salesId = members.get(SALES);
    founderId = members.get(FOUNDER);
    colleagueId = members.get(COLLEAGUE);
  });

  it("stores exactly the prospect, busy and owner-only rows for a mixed page", async () => {
    await capture([
      event({
        guests: { [JANE]: "accepted", [COLLEAGUE]: "tentative" },
        hangoutLink: MEET_URL,
      }),
      event({
        id: "internal",
        summary: "Internal planning",
        guests: { [COLLEAGUE]: "accepted" },
        start: { date: "2027-03-06" },
        end: { date: "2027-03-07" },
        hangoutLink: MEET_URL,
      }),
      event({
        id: "private",
        summary: "Private errand",
        visibility: "private",
      }),
      event({
        id: "unknown",
        summary: "First call",
        status: "tentative",
        organizer: STRANGER,
        guests: { [SALES]: "accepted", [JANE]: "declined" },
      }),
    ]);

    const times = {
      starts_at: new Date("2027-03-05T14:00:00Z"),
      ends_at: new Date("2027-03-05T14:30:00Z"),
      is_all_day: false,
      time_zone: "America/New_York",
      status: "confirmed",
      owner_sales_id: salesId,
      outcome: null,
    };
    const busy = {
      ...times,
      kind: "busy",
      title: null,
      meet_url: null,
      calendar_url: null,
      organizer_side: null,
    };
    expect(await readMeetings()).toEqual([
      {
        ...times,
        kind: "prospect",
        title: "Intro call",
        meet_url: MEET_URL,
        calendar_url: CALENDAR_URL,
        organizer_side: "ours",
      },
      {
        ...busy,
        starts_at: new Date("2027-03-06T00:00:00Z"),
        ends_at: new Date("2027-03-07T00:00:00Z"),
        is_all_day: true,
        time_zone: null,
      },
      busy,
      {
        ...times,
        kind: "unknown_guest",
        title: "First call",
        status: "tentative",
        meet_url: null,
        calendar_url: CALENDAR_URL,
        organizer_side: "theirs",
      },
    ]);
    const guest = { contact_id: null, sales_id: null, email: null };
    expect(await readGuests()).toEqual([
      {
        ...guest,
        title: "Intro call",
        contact_id: JANE_ID,
        response: "accepted",
      },
      {
        ...guest,
        title: "Intro call",
        sales_id: colleagueId,
        response: "tentative",
      },
      {
        ...guest,
        title: "Intro call",
        sales_id: salesId,
        response: "accepted",
      },
      {
        ...guest,
        title: "First call",
        contact_id: JANE_ID,
        response: "declined",
      },
      {
        ...guest,
        title: "First call",
        sales_id: salesId,
        response: "accepted",
      },
      {
        ...guest,
        title: "First call",
        email: STRANGER,
        response: "accepted",
      },
    ]);
  });

  it("deletes an unknown guest's meeting after 30 days and does not bring it back on a replay", async () => {
    const page = [
      event({ guests: { [STRANGER]: "accepted" } }),
      event({
        id: "mixed",
        summary: "Mixed call",
        guests: { [JANE]: "accepted", [STRANGER]: "accepted" },
      }),
    ];
    await capture(page);
    await capture([]);
    const before = await readMeetings();
    await expireAddresses();

    await capture(page);

    expect(before).toMatchObject([
      { kind: "unknown_guest" },
      { kind: "unknown_guest" },
    ]);
    expect(await readMeetings()).toMatchObject([
      { kind: "prospect", title: "Mixed call" },
    ]);
    expect((await readGuests()).filter(({ email }) => email !== null)).toEqual(
      [],
    );
  });

  it("keeps an unknown guest's meeting for the team once the person is a contact", async () => {
    await capture([event({ guests: { [STRANGER]: "accepted" } })]);
    await addContact(402, STRANGER);
    await expireAddresses();

    await capture([]);

    expect(await readMeetings()).toMatchObject([{ kind: "prospect" }]);
    expect(await readGuests()).toMatchObject([
      { contact_id: 402, email: null, response: "accepted" },
      { sales_id: salesId },
    ]);
  });

  it("keeps a shared address's meeting for the contact whom a reviewer chose", async () => {
    await capture([event({ guests: { [FRONT_DESK]: "accepted" } })]);
    const before = await readMeetings();
    const [{ id }] = await rowsOf("select id from public.crm_match_queue");
    await become("authenticated", OWNER);
    await database.query(
      "select public.resolve_crm_match($1, $2, null, 'Synthetic choice')",
      [id, JANE_ID],
    );
    await database.exec("reset role");
    await expireAddresses();

    await capture([]);

    expect(before).toMatchObject([{ kind: "unknown_guest" }]);
    expect(await readMeetings()).toMatchObject([{ kind: "prospect" }]);
    expect(await readGuests()).toMatchObject([
      { contact_id: JANE_ID, email: null },
      { sales_id: salesId },
    ]);
  });

  it("drops description, location, attachments and dial-in text", async () => {
    await capture([
      event({
        guests: { [JANE]: "accepted", [STRANGER]: "accepted" },
        description: MARKER,
        location: MARKER,
        attachments: [{ title: MARKER, fileUrl: `https://x.test/${MARKER}` }],
        attendees: [
          { email: JANE, displayName: MARKER, comment: MARKER },
          { email: STRANGER, displayName: MARKER, comment: MARKER },
        ],
        conferenceData: {
          notes: MARKER,
          entryPoints: [
            { entryPointType: "phone", uri: `tel:${MARKER}`, pin: MARKER },
            { entryPointType: "sip", uri: `sip:${MARKER}@x.test` },
            {
              entryPointType: "video",
              uri: `${MEET_URL}?pin=${MARKER}`,
              passcode: MARKER,
            },
          ],
        },
      }),
    ]);

    const stored = JSON.stringify(
      await rowsOf(
        "select * from public.crm_meetings left join public.crm_meeting_guests as guest on guest.meeting_id = crm_meetings.id",
      ),
    );
    expect(stored).toContain(MEET_URL);
    expect(stored).not.toContain(MARKER);
  });

  const entryPoint = (uri: string, entryPointType = "video") => ({
    conferenceData: { entryPoints: [{ entryPointType, uri }] },
  });

  it.each<[string, Fields, string | null]>([
    ["a Meet link", { hangoutLink: MEET_URL }, MEET_URL],
    ["a link's query", { hangoutLink: `${MEET_URL}?pin=1#x` }, MEET_URL],
    ["a video entry point", entryPoint(MEET_URL), MEET_URL],
    [
      "a lookalike host",
      { hangoutLink: "https://meet.google.com.example.test/x" },
      null,
    ],
    ["plain http", { hangoutLink: "http://meet.google.com/x" }, null],
    ["a user name", { hangoutLink: "https://meet.google.com@x.test/x" }, null],
    [
      "another video provider",
      entryPoint("https://video.example.test/meet.google.com/x"),
      null,
    ],
    ["a phone entry point", entryPoint(MEET_URL, "phone"), null],
  ])(
    "keeps a Meet link only from https://meet.google.com/: %s",
    async (_label, fields, expected) => {
      await capture([event(fields)]);

      expect(await readMeetings()).toMatchObject([{ meet_url: expected }]);
    },
  );

  it("keeps one record for one meeting on two connected accounts, then moves and cancels it", async () => {
    const shared = {
      organizer: JANE,
      guests: { [SALES]: "accepted", [FOUNDER]: "accepted" },
    };
    const moved = event({
      ...shared,
      day: "2027-03-10",
      updated: "2026-01-06T10:00:00Z",
    });
    await capture([event(shared)]);
    await capture([event(shared)], FOUNDER);
    const first = await readRecord();

    await capture([moved], FOUNDER);
    await capture([moved]);
    await capture([event(shared)]);
    const second = await readRecord();
    await capture([cancelled("2026-01-07T10:00:00Z")]);
    const afterOneCancels = await readRecord();
    await capture([cancelled("2026-01-07T10:00:00Z")], FOUNDER);
    await capture([moved]);
    const last = await readRecord();

    expect(first).toMatchObject({
      status: "confirmed",
      owner_sales_id: salesId,
    });
    expect(second).toMatchObject({
      id: first.id,
      owner_sales_id: salesId,
      starts_at: new Date("2027-03-10T14:00:00Z"),
    });
    expect(afterOneCancels).toMatchObject({ status: "confirmed" });
    expect(last).toMatchObject({
      id: first.id,
      status: "cancelled",
      starts_at: new Date("2027-03-10T14:00:00Z"),
    });
  });

  it("opens a cancelled record again when another account's older copy is still open", async () => {
    const shared = {
      organizer: JANE,
      guests: { [SALES]: "accepted", [FOUNDER]: "accepted" },
    };
    await capture([event(shared), cancelled("2026-01-07T10:00:00Z")]);
    const afterCancel = await readRecord();

    await capture([event(shared)], FOUNDER);

    expect(afterCancel).toMatchObject({ status: "cancelled" });
    expect(await readRecord()).toMatchObject({ status: "confirmed" });
  });

  it("turns a meeting that becomes private into a busy block without its content", async () => {
    await capture([event({ hangoutLink: MEET_URL })]);
    await database.exec(
      "update public.crm_meetings set outcome = 'went_well', outcome_note = 'Wants pricing', outcome_at = now() where kind = 'prospect'",
    );

    await capture([
      event({
        visibility: "private",
        day: "2027-03-10",
        updated: "2026-01-06T10:00:00Z",
      }),
    ]);
    const afterPrivate = await readRecord();
    await capture([cancelled("2026-01-07T10:00:00Z")]);

    expect(afterPrivate).toMatchObject({
      kind: "busy",
      title: null,
      meet_url: null,
      calendar_url: null,
      organizer_side: null,
      outcome: "went_well",
      outcome_note: "Wants pricing",
      status: "confirmed",
      starts_at: new Date("2027-03-10T14:00:00Z"),
    });
    expect(await readGuests()).toEqual([]);
    expect(await readRecord()).toMatchObject({
      kind: "busy",
      status: "cancelled",
    });
  });

  it("keeps the newest time of a private meeting when another account's copy is older", async () => {
    await capture([
      event({
        visibility: "private",
        day: "2027-03-10",
        updated: "2026-01-06T10:00:00Z",
      }),
    ]);

    await capture([event({ organizer: JANE })], FOUNDER);
    await capture([cancelled("2026-01-08T10:00:00Z")], FOUNDER);

    expect(await readRecord()).toMatchObject({
      kind: "busy",
      owner_sales_id: salesId,
      status: "confirmed",
      starts_at: new Date("2027-03-10T14:00:00Z"),
    });
  });

  it("keeps the guests that an incomplete list leaves out and removes those a complete list leaves out", async () => {
    const guests = { [JANE]: "accepted", [STRANGER]: "needsAction" };
    await capture([event({ guests })]);

    await capture([
      event({
        guests: {},
        attendeesOmitted: true,
        updated: "2026-01-06T10:00:00Z",
      }),
    ]);
    const afterIncomplete = [await readMeetings(), await readGuests()];
    await capture([
      event({
        guests: { [JANE]: "declined" },
        updated: "2026-01-07T10:00:00Z",
      }),
    ]);

    expect(afterIncomplete).toMatchObject([
      [{ kind: "unknown_guest" }],
      [{ contact_id: JANE_ID }, { sales_id: salesId }, { email: STRANGER }],
    ]);
    expect(await readMeetings()).toMatchObject([{ kind: "prospect" }]);
    expect(await readGuests()).toMatchObject([
      { contact_id: JANE_ID, response: "declined" },
      { sales_id: salesId },
    ]);
  });

  it("does not take a shared calendar for an outside guest", async () => {
    await capture([
      event({
        organizer: "synthetic@group.calendar.google.com",
        guests: { [SALES]: "accepted", [COLLEAGUE]: "accepted" },
      }),
    ]);

    expect(await readMeetings()).toMatchObject([
      { kind: "busy", owner_sales_id: salesId },
    ]);
  });

  it("gives a meeting to the teammate who organizes it", async () => {
    await capture([
      event({
        organizer: COLLEAGUE,
        guests: { [SALES]: "accepted", [STRANGER]: "accepted" },
      }),
    ]);

    expect(await readMeetings()).toMatchObject([
      { kind: "unknown_guest", owner_sales_id: colleagueId },
    ]);
    expect(colleagueId).not.toBe(founderId);
  });

  it("stores a title with a patient name pattern as Meeting", async () => {
    await capture([
      event({ summary: "Intro - patient name Synthetic Person" }),
      event({ id: "clean", summary: " Pricing \n review " }),
      event({ id: "header", summary: "Intro\nSubject: Synthetic" }),
      event({ id: "long", summary: "x ".repeat(150) }),
      event({ id: "untitled", summary: undefined }),
    ]);

    expect((await readMeetings()).map(({ title }) => title)).toEqual([
      "Meeting",
      "Pricing review",
      "Meeting",
      "Meeting",
      "Meeting",
    ]);
  });

  it("stores an event whose zone or times the record cannot hold and keeps the rest of the page", async () => {
    const start = { dateTime: "2027-03-05T14:00:00Z", timeZone: "+05:00" };

    await capture([
      event({ start, end: { ...start, dateTime: "2027-03-05T13:00:00Z" } }),
      event({ id: "next" }),
    ]);

    expect(await readMeetings()).toMatchObject([
      { time_zone: "UTC", ends_at: new Date("2027-03-05T14:00:00Z") },
      { time_zone: "America/New_York" },
    ]);
  });

  it("ignores a malformed newer copy so another account can still cancel (#408 f-1)", async () => {
    const malformed = {
      id: "synthetic-event",
      status: "confirmed",
      updated: "2026-01-06T10:00:00Z",
      organizer: { email: JANE },
    };
    await capture(
      [event({ organizer: JANE, guests: { [FOUNDER]: "accepted" } })],
      FOUNDER,
    );

    const report = await capture([malformed]);
    await capture([cancelled("2026-01-07T10:00:00Z")], FOUNDER);

    expect(report).toMatchObject({ invalid: 1 });
    expect(
      await rowsOf("select account_key from public.crm_calendar_copies"),
    ).toEqual([{ account_key: (await toAccountId(FOUNDER)).slice(0, 32) }]);
    expect(
      await rowsOf(
        "select summary from public.crm_activity_events order by occurred_at desc limit 1",
      ),
    ).toEqual([{ summary: expect.stringMatching(/^Meeting cancelled: /) }]);
    expect(await readRecord()).toMatchObject({ status: "cancelled" });
  });

  it("keeps a held acceptance while its holding account stays open (#408 f-2)", async () => {
    const shared = { id: "shared_f2", organizer: COLLEAGUE };
    await capture([
      event({
        ...shared,
        guests: { [FRONT_DESK]: "accepted", [SECOND_DESK]: "needsAction" },
      }),
    ]);

    await capture(
      [
        event({
          ...shared,
          guests: { [SECOND_DESK]: "needsAction" },
          attendeesOmitted: false,
          updated: "2026-01-06T10:00:00Z",
        }),
      ],
      FOUNDER,
    );

    expect(
      await rowsOf("select interest from crm_private.calendar_held_meetings"),
    ).toEqual([{ interest: "meeting_accepted" }]);
  });

  const addAddress = (contactId: number, email: string) =>
    database.exec(
      `insert into public.contact_channels (contact_id, kind, value) values (${contactId}, 'email', '${email}')`,
    );

  const forgetRecords = () =>
    database.exec(`
      delete from public.crm_meetings where id not in (${[PROSPECT, UNKNOWN_GUEST, BUSY, RUN_PROSPECT]});
      delete from crm_private.calendar_guest_lists;`);

  const readAs = async (userId: string) => {
    await become("authenticated", userId);
    const emails = await rowsOf(
      `select guest.email from public.crm_meeting_guests as guest
       where guest.meeting_id not in (${[PROSPECT, UNKNOWN_GUEST, BUSY, RUN_PROSPECT]}) and guest.email is not null`,
    );
    const meetings = await readMeetings();
    await database.exec("reset role");
    return {
      meetings: meetings.length,
      emails: emails.map((row) => row.email),
    };
  };

  const SALES_USER = "00000000-0000-4000-8000-000000000011";
  const FOUNDER_USER = "00000000-0000-4000-8000-000000000012";

  describe("owner-only meetings", () => {
    it("stays owner-only when a complete list of the same version names an unknown guest", async () => {
      await capture([event({ attendeesOmitted: true })]);

      await capture([
        event({ guests: { [JANE]: "needsAction", [STRANGER]: "accepted" } }),
      ]);

      expect(await readMeetings()).toMatchObject([{ kind: "unknown_guest" }]);
      expect(await readAs(SALES_USER)).toEqual({
        meetings: 1,
        emails: [STRANGER],
      });
      expect(await readAs(TEAMMATE)).toEqual({ meetings: 0, emails: [] });
    });

    it("stores the unknown guests of meetings that were captured before records existed", async () => {
      const page = [
        event({ guests: { [JANE]: "accepted", [STRANGER]: "accepted" } }),
        event({ id: "stranger", guests: { [STRANGER]: "accepted" } }),
      ];
      await capture(page);
      await forgetRecords();

      await capture(page);

      expect(await readMeetings()).toMatchObject([
        { kind: "unknown_guest" },
        { kind: "unknown_guest" },
      ]);
      expect(await readAs(TEAMMATE)).toEqual({ meetings: 0, emails: [] });
    });

    it.each(["2026-01-05T10:00:00Z", "2026-01-06T10:00:00Z"])(
      "keeps an unknown guest whom another account's %s list leaves out until their own account drops them",
      async (updated) => {
        const guests = { [JANE]: "needsAction" };
        await capture([
          event({
            organizer: COLLEAGUE,
            guests: { ...guests, [STRANGER]: "accepted" },
          }),
        ]);

        await capture(
          [event({ organizer: COLLEAGUE, guests, updated })],
          FOUNDER,
        );
        const whileHeld = await readMeetings();
        await capture([
          event({
            organizer: COLLEAGUE,
            guests,
            updated: "2026-01-07T10:00:00Z",
          }),
        ]);

        expect(whileHeld).toMatchObject([{ kind: "unknown_guest" }]);
        expect(await readMeetings()).toMatchObject([{ kind: "prospect" }]);
      },
    );

    it("hides a meeting with an unknown guest whose address the record cannot hold", async () => {
      await capture([
        event({
          guests: { [JANE]: "accepted", "visitor@localhost": "accepted" },
        }),
      ]);

      expect(await readMeetings()).toMatchObject([
        { kind: "busy", title: null, owner_sales_id: salesId },
      ]);
    });
  });

  describe("ownership", () => {
    it("gives a private meeting to its organizer when a guest's copy came first", async () => {
      const hidden = event({
        visibility: "private",
        guests: { [FOUNDER]: "accepted" },
      });
      await capture([hidden], FOUNDER);
      await capture([hidden]);

      await capture([
        event({
          guests: { [STRANGER]: "accepted" },
          updated: "2026-01-06T10:00:00Z",
        }),
      ]);

      expect(await readAs(SALES_USER)).toEqual({
        meetings: 1,
        emails: [STRANGER],
      });
      expect(await readAs(FOUNDER_USER)).toEqual({ meetings: 0, emails: [] });
    });

    it.each([{}, { visibility: "private" }])(
      "takes an outside organizer's meeting from a member whom a newer list leaves out: %j",
      async (fields) => {
        const organizer = JANE;
        await capture(
          [
            event({
              organizer,
              guests: { [SALES]: "accepted", [FOUNDER]: "accepted" },
            }),
          ],
          FOUNDER,
        );

        await capture([
          event({
            organizer,
            guests: { [SALES]: "accepted", [STRANGER]: "accepted" },
            updated: "2026-01-06T10:00:00Z",
            ...fields,
          }),
        ]);

        expect(await readMeetings()).toMatchObject([
          { owner_sales_id: salesId },
        ]);
        expect(await readAs(FOUNDER_USER)).toEqual({ meetings: 0, emails: [] });
      },
    );

    it("takes a meeting from a member whose copy was cancelled when the newer list is incomplete", async () => {
      const shared = { organizer: JANE, guests: { [STRANGER]: "accepted" } };
      await capture([event(shared)], FOUNDER);
      await capture([event(shared)]);
      await capture([cancelled("2026-01-06T10:00:00Z")], FOUNDER);

      await capture([
        event({
          ...shared,
          attendeesOmitted: true,
          updated: "2026-01-07T10:00:00Z",
        }),
      ]);

      expect(await readMeetings()).toMatchObject([{ owner_sales_id: salesId }]);
    });

    it.each<[string, Fields]>([
      ["still names them", { guests: { [FOUNDER]: "declined" } }],
      ["is incomplete", { guests: {}, attendeesOmitted: true }],
    ])("keeps the first owner when a newer list %s", async (_label, fields) => {
      const organizer = STRANGER;
      await capture(
        [event({ organizer, guests: { [FOUNDER]: "accepted" } })],
        FOUNDER,
      );

      await capture([
        event({ organizer, updated: "2026-01-06T10:00:00Z", ...fields }),
      ]);

      expect(await readMeetings()).toMatchObject([
        { kind: "unknown_guest", owner_sales_id: founderId },
      ]);
    });
  });

  describe("moves and cancellations", () => {
    const shared = {
      organizer: JANE,
      guests: { [SALES]: "accepted", [FOUNDER]: "accepted" },
    };
    const MOVED_TO = new Date("2027-03-10T14:00:00Z");
    const moved = (fields: Fields = {}) =>
      event({
        ...shared,
        day: "2027-03-10",
        updated: "2026-01-06T10:00:00Z",
        ...fields,
      });

    it("keeps the newest move when an account's unchanged copy is replayed", async () => {
      await capture([event(shared)]);
      await capture([event(shared)], FOUNDER);
      await capture(
        [moved({ guests: { ...shared.guests, [STRANGER]: "accepted" } })],
        FOUNDER,
      );
      await capture([cancelled("2026-01-07T10:00:00Z")], FOUNDER);
      const before = [await readRecord(), await readGuests()];

      await capture([event(shared)]);
      const afterReplay = [await readRecord(), await readGuests()];
      await capture([
        event({
          ...shared,
          day: "2027-03-12",
          updated: "2026-01-08T10:00:00Z",
        }),
      ]);

      expect(before[0]).toMatchObject({
        kind: "unknown_guest",
        status: "confirmed",
        starts_at: MOVED_TO,
      });
      expect(afterReplay).toEqual(before);
      expect(await readRecord()).toMatchObject({
        kind: "prospect",
        starts_at: new Date("2027-03-12T14:00:00Z"),
      });
    });

    it("keeps the newest move when an older open copy opens a cancelled record again", async () => {
      await capture([event(shared), moved()]);
      await capture([cancelled("2026-01-07T10:00:00Z")]);

      await capture([event(shared)], FOUNDER);

      expect(await readRecord()).toMatchObject({
        status: "confirmed",
        starts_at: MOVED_TO,
      });
    });

    it.each<[string, Fields, string]>([
      ["a tentative", { status: "tentative" }, "tentative"],
      ["a confirmed", {}, "confirmed"],
      [
        "a tentative private",
        { status: "tentative", visibility: "private" },
        "tentative",
      ],
      ["a confirmed private", { visibility: "private" }, "confirmed"],
    ])(
      "opens a cancelled record again with the status of %s newest move",
      async (_label, fields, status) => {
        const organizer = COLLEAGUE;
        const older = event({
          ...shared,
          organizer,
          status: status === "tentative" ? "confirmed" : "tentative",
        });
        await capture([older]);
        await capture([moved({ organizer, ...fields })]);
        await capture([cancelled("2026-01-07T10:00:00Z")]);
        const afterCancel = await readRecord();

        await capture([older], FOUNDER);

        expect(afterCancel).toMatchObject({ status: "cancelled" });
        expect(await readRecord()).toMatchObject({
          status,
          starts_at: MOVED_TO,
          source_version: Date.parse("2026-01-06T10:00:00Z"),
        });
      },
    );

    it.each<[string, object]>([
      ["a dated", cancelled("2026-01-07T10:00:00Z")],
      ["an undated", { status: "cancelled" }],
      [
        "a still private",
        cancelled("2026-01-07T10:00:00Z", { visibility: "private" }),
      ],
    ])(
      "cancels a private meeting whose owner has no connected account once every copy has %s cancellation",
      async (_label, cancellation) => {
        const guests = { ...shared.guests, [JANE]: "accepted" };
        const colleagues = { organizer: COLLEAGUE, guests };
        for (const order of [
          [SALES, FOUNDER],
          [FOUNDER, SALES],
        ]) {
          const id = order.join();
          const withId = (fields: Fields) =>
            event({ ...colleagues, id, ...fields });
          await capture([withId({})]);
          await capture([withId({})], FOUNDER);
          await capture([
            withId({
              visibility: "private",
              updated: "2026-01-06T10:00:00Z",
            }),
          ]);
          const readStatus = async () =>
            (
              await rowsOf(
                "select kind, status from public.crm_meetings order by id desc limit 1",
              )
            )[0];

          await capture([{ ...cancellation, id }], order[0]);
          const afterOne = await readStatus();
          await capture([{ ...cancellation, id }], order[1]);

          expect(afterOne).toEqual({ kind: "busy", status: "confirmed" });
          expect(await readStatus()).toEqual({
            kind: "busy",
            status: "cancelled",
          });
        }
      },
    );

    it("keeps a private meeting open until both accounts cancel after one restores an undated cancellation", async () => {
      const hidden = { ...shared, organizer: COLLEAGUE, visibility: "private" };
      await capture([event(hidden)]);
      await capture([event(hidden)], FOUNDER);
      const readStatus = async () => (await readRecord()).status;

      await capture([{ id: "synthetic-event", status: "cancelled" }]);
      const afterCancel = await readStatus();
      await capture([event({ ...hidden, updated: "2026-01-06T10:00:00Z" })]);
      const afterRestore = await readStatus();
      await capture([cancelled("2026-01-07T10:00:00Z")], FOUNDER);
      const afterOtherCancel = await readStatus();
      await capture([cancelled("2026-01-08T10:00:00Z")]);

      expect({ afterCancel, afterRestore, afterOtherCancel }).toEqual({
        afterCancel: "confirmed",
        afterRestore: "confirmed",
        afterOtherCancel: "confirmed",
      });
      expect(await readRecord()).toMatchObject({
        kind: "busy",
        status: "cancelled",
      });
    });
  });

  it("keeps a private meeting cancelled when a guest's unchanged copy is replayed after its owner cancels", async () => {
    const hidden = event({
      organizer: JANE,
      visibility: "private",
      guests: { [SALES]: "accepted", [FOUNDER]: "accepted" },
    });
    await capture([hidden]);
    await capture([hidden], FOUNDER);
    await capture([cancelled("2026-01-06T10:00:00Z")]);

    await capture([hidden], FOUNDER);

    expect(await readRecord()).toMatchObject({
      kind: "busy",
      status: "cancelled",
      owner_sales_id: salesId,
    });
  });

  describe("expired addresses", () => {
    const shared = {
      organizer: STRANGER,
      guests: {
        [SALES]: "accepted",
        [FOUNDER]: "accepted",
        [JANE]: "accepted",
      },
    };

    it("does not bring back an expired address when another account first shows the unchanged event", async () => {
      await capture([event(shared)]);
      await expireAddresses();
      await capture([]);

      await capture([event(shared)], FOUNDER);
      await capture([event(shared)]);

      expect(await readMeetings()).toMatchObject([{ kind: "prospect" }]);
      expect((await readGuests()).filter(({ email }) => email)).toEqual([]);
    });

    it("does not bring back an expired meeting when another account first shows the unchanged event", async () => {
      const alone = { ...shared, guests: { [SALES]: "accepted" } };
      await capture([event(alone)]);
      await expireAddresses();

      await capture([event(alone)], FOUNDER);

      expect(await readMeetings()).toEqual([]);
    });

    it("leaves only a busy block at the new time once the contact leaves and an expired guest is left", async () => {
      const organizer = COLLEAGUE;
      await capture([event({ organizer })]);
      await capture(
        [event({ organizer, guests: { [STRANGER]: "accepted" } })],
        FOUNDER,
      );
      await expireAddresses();

      await capture([
        event({
          organizer,
          guests: { [SALES]: "accepted" },
          day: "2027-03-10",
          updated: "2026-01-06T10:00:00Z",
        }),
      ]);

      expect(await readRecord()).toMatchObject({
        kind: "busy",
        title: null,
        starts_at: new Date("2027-03-10T14:00:00Z"),
      });
      expect(await readGuests()).toEqual([]);
    });

    describe("with an outcome", () => {
      const OUTCOME = {
        outcome: "went_well",
        outcome_note: "Wants pricing first.",
      };
      const JANE_ONLY = { [SALES]: "accepted", [JANE]: "accepted" };
      const newer = (fields: Fields) =>
        event({ organizer: JANE, updated: "2026-01-06T10:00:00Z", ...fields });

      beforeEach(async () => {
        await capture([
          event({
            organizer: JANE,
            guests: { ...JANE_ONLY, [STRANGER]: "accepted" },
          }),
        ]);
        await expireAddresses();
        await capture([]);
        const { id } = await readRecord();
        await become("authenticated", TEAMMATE);
        await database.query(
          "select public.set_meeting_outcome($1, 'went_well', 'Wants pricing first.')",
          [id],
        );
        await database.exec("reset role");
      });

      it.each<[string, Fields, string]>([
        [
          "an incomplete list",
          { guests: JANE_ONLY, attendeesOmitted: true },
          SALES,
        ],
        ["a complete list", { guests: JANE_ONLY }, SALES],
        ["another account's complete list", { guests: JANE_ONLY }, FOUNDER],
      ])(
        "keeps the prospect when %s of a newer version names only the contact",
        async (_label, fields, account) => {
          await capture([newer({ day: "2027-03-10", ...fields })], account);

          expect(await readRecord()).toMatchObject({
            ...OUTCOME,
            kind: "prospect",
            starts_at: new Date("2027-03-10T14:00:00Z"),
          });
          expect(await readGuests()).toMatchObject([
            { contact_id: JANE_ID, response: "accepted" },
            { sales_id: salesId },
          ]);

          await capture([
            newer({ guests: JANE_ONLY, updated: "2026-01-07T10:00:00Z" }),
          ]);

          expect(await readRecord()).toMatchObject({
            ...OUTCOME,
            kind: "prospect",
          });
        },
      );

      it("still hides a newer version that names a guest whose address the record cannot hold", async () => {
        await capture([
          newer({
            guests: { ...JANE_ONLY, "visitor@localhost": "accepted" },
            attendeesOmitted: true,
          }),
        ]);

        expect(await readRecord()).toMatchObject({ kind: "busy", title: null });
        expect(await readAs(TEAMMATE)).toEqual({ meetings: 0, emails: [] });
      });

      it("keeps an address that came back owner-only when a later incomplete list leaves it out", async () => {
        await capture([
          newer({ guests: { ...JANE_ONLY, [STRANGER]: "accepted" } }),
        ]);

        await capture([
          newer({
            guests: JANE_ONLY,
            attendeesOmitted: true,
            updated: "2026-01-07T10:00:00Z",
          }),
        ]);

        expect(await readRecord()).toMatchObject({ kind: "unknown_guest" });
        expect(await readAs(TEAMMATE)).toEqual({ meetings: 0, emails: [] });
      });

      it.each<[string, Fields]>([
        ["private", { visibility: "private" }],
        ["internal", { organizer: SALES, guests: { [COLLEAGUE]: "accepted" } }],
      ])(
        "keeps the outcome while a newer version is %s and once it is public again",
        async (_label, fields) => {
          await capture([newer(fields)]);
          const whileBusy = await readRecord();
          const seenByTeammate = await readAs(TEAMMATE);
          await capture([
            newer({ guests: JANE_ONLY, updated: "2026-01-07T10:00:00Z" }),
          ]);

          expect(whileBusy).toMatchObject({ ...OUTCOME, kind: "busy" });
          expect(seenByTeammate).toEqual({ meetings: 0, emails: [] });
          expect(await readRecord()).toMatchObject({
            ...OUTCOME,
            kind: "prospect",
          });
        },
      );
    });

    it("stores an expired address again once the event changes", async () => {
      await capture([event(shared)]);
      await expireAddresses();
      await capture([]);

      await capture(
        [event({ ...shared, updated: "2026-01-06T10:00:00Z" })],
        FOUNDER,
      );

      expect(await readMeetings()).toMatchObject([{ kind: "unknown_guest" }]);
      expect(await readAs(SALES_USER)).toEqual({
        meetings: 1,
        emails: [STRANGER],
      });
    });
  });

  describe("accepted responses", () => {
    const readContacts = async () =>
      (await readGuests())
        .filter(({ contact_id }) => contact_id)
        .map(({ contact_id, response }) => [contact_id, response]);

    it("keeps the accepted response that a still-open account holds after a reviewer's choice", async () => {
      const organizer = COLLEAGUE;
      const guests = { [SECOND_DESK]: "needsAction" };
      await capture([
        event({ organizer, guests: { [FRONT_DESK]: "accepted", ...guests } }),
      ]);
      await capture(
        [event({ organizer, guests, updated: "2026-01-06T10:00:00Z" })],
        FOUNDER,
      );
      const [{ id }] = await rowsOf("select id from public.crm_match_queue");
      await become("authenticated", OWNER);
      await database.query(
        "select public.resolve_crm_match($1, $2, null, 'Synthetic choice')",
        [id, JANE_ID],
      );
      await database.exec("reset role");

      await capture([]);
      const afterChoice = await readContacts();
      await capture(
        [event({ organizer, guests, updated: "2026-01-07T10:00:00Z" })],
        FOUNDER,
      );
      const whileHeld = await readContacts();
      await capture([
        event({ organizer, guests, updated: "2026-01-08T10:00:00Z" }),
      ]);

      expect(afterChoice).toEqual([[JANE_ID, "accepted"]]);
      expect(whileHeld).toEqual([[JANE_ID, "accepted"]]);
      expect(await readContacts()).toEqual([[JANE_ID, "needsAction"]]);
    });

    it("keeps a contact's acceptance at an address that only another account's list shows", async () => {
      const organizer = COLLEAGUE;
      await addAddress(JANE_ID, STRANGER);
      await capture([event({ organizer, guests: { [STRANGER]: "accepted" } })]);

      await capture(
        [event({ organizer, updated: "2026-01-06T10:00:00Z" })],
        FOUNDER,
      );

      expect(await readContacts()).toEqual([[JANE_ID, "accepted"]]);
    });

    it.each([
      ["needsAction", "accepted", "accepted"],
      ["accepted", "declined", "accepted"],
      ["tentative", "declined", "tentative"],
    ])(
      "keeps the right response when a %s contact gains a %s guest's address",
      async (own, other, expected) => {
        const page = [event({ guests: { [JANE]: own, [STRANGER]: other } })];
        await capture(page);
        await addAddress(JANE_ID, STRANGER);

        await capture([]);
        const afterSweep = await readContacts();
        await capture(page);

        expect(afterSweep).toEqual([[JANE_ID, expected]]);
        expect(await readContacts()).toEqual(afterSweep);
        expect(await readMeetings()).toMatchObject([{ kind: "prospect" }]);
      },
    );
  });
});
