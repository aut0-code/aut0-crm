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
