// @vitest-environment node
import path from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { build } from "esbuild";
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
import {
  CalendarWriteError,
  deriveGoogleEventId,
  hashCalendarRequest,
  parseCalendarWriteMode,
  resolveGuestChannels,
  resolveMeetingWindow,
  resolveZonedDateTime,
  type CalendarWriteMode,
  type CalendarWriteRequest,
} from "./calendarWriter.ts";
import { toAccountId } from "./googleConsent.ts";

const DATABASE_TIMEOUT_MS = 120_000;

const NEW_YORK = "America/New_York";
const ACCOUNT_ID = "a".repeat(64);
const MEMBER = "00000000-0000-4000-8000-000000000001";
const MEMBER_EMAIL = "member@example.invalid";
const RUN = "synthetic-run";
const MEETING_KEY = "b".repeat(32);
const REQUEST_HASH = "c".repeat(64);
const EVENT_ID = "synthetic0event";

const DIRECT = 1;
const TWO_ADDRESSES = 2;
const DO_NOT_CONTACT = 3;
const MERGED_AWAY = 4;
const SHARES_RESTRICTED_ADDRESS = 5;
const OFFICE_ONLY = 6;
const OFFICE_ADDRESS_AS_OWN = 7;
const NO_EMAIL = 8;
const IN_RUN = 9;
const MISSING = 999;

const LIVE: CalendarWriteMode = { mode: "live", allowlist: null };
const TEST: CalendarWriteMode = {
  mode: "test",
  allowlist: ["direct@example.invalid", "other@example.invalid"],
};

const codeOf = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    if (error instanceof CalendarWriteError) return error.code;
    throw error;
  }
  return "no error";
};

describe("resolveZonedDateTime", () => {
  it.each([
    ["the day before spring forward", "2027-03-13T09:00", "-05:00"],
    ["the day of spring forward", "2027-03-14T09:00", "-04:00"],
    ["the minute before the skipped hour", "2027-03-14T01:59", "-05:00"],
    ["the minute after the skipped hour", "2027-03-14T03:00", "-04:00"],
    ["the day before fall back", "2027-11-06T09:00", "-04:00"],
    ["the day of fall back", "2027-11-07T09:00", "-05:00"],
  ])("keeps the chosen local time on %s", (_day, local, offset) => {
    const dateTime = `${local}:00${offset}`;

    expect(resolveZonedDateTime(local, NEW_YORK)).toEqual({
      dateTime,
      timeZone: NEW_YORK,
      utcMs: Date.parse(dateTime),
    });
  });

  it("reads a repeated hour as its first instant unless the offset names the second", () => {
    const first = resolveZonedDateTime("2027-11-07T01:30:00", NEW_YORK);
    const second = resolveZonedDateTime("2027-11-07T01:30:00-05:00", NEW_YORK);

    expect(first.dateTime).toBe("2027-11-07T01:30:00-04:00");
    expect(second.dateTime).toBe("2027-11-07T01:30:00-05:00");
    expect(second.utcMs - first.utcMs).toBe(60 * 60 * 1000);
  });

  it.each([
    ["Asia/Kathmandu", "2027-06-01T09:15:30", "+05:45"],
    ["Australia/Lord_Howe", "2027-04-04T12:00:00", "+10:30"],
    ["Pacific/Kiritimati", "2027-01-01T00:00:00", "+14:00"],
    ["America/St_Johns", "2027-01-01T00:00:00", "-03:30"],
    ["UTC", "2027-01-01T00:00:00", "+00:00"],
  ])("adds the offset of %s", (timeZone, local, offset) => {
    expect(resolveZonedDateTime(local, timeZone).dateTime).toBe(
      `${local}${offset}`,
    );
  });

  it("accepts Z only where the zone is at UTC", () => {
    expect(resolveZonedDateTime("2027-01-04T15:00:00Z", "UTC").dateTime).toBe(
      "2027-01-04T15:00:00+00:00",
    );
    expect(
      codeOf(() => resolveZonedDateTime("2027-01-04T15:00:00Z", NEW_YORK)),
    ).toBe("offset_mismatch");
  });

  it.each([
    ["a skipped local time", "2027-03-14T02:30:00", "invalid_local_time"],
    [
      "a skipped local time with the winter offset",
      "2027-03-14T02:30:00-05:00",
      "invalid_local_time",
    ],
    [
      "a skipped local time with the summer offset",
      "2027-03-14T02:30:00-04:00",
      "invalid_local_time",
    ],
    [
      "the wrong offset for the day",
      "2027-07-01T09:00:00-05:00",
      "offset_mismatch",
    ],
    ["a day that does not exist", "2027-02-30T09:00", "invalid_date_time"],
    ["hour 24", "2027-02-01T24:00:00", "invalid_date_time"],
    ["a date without a time", "2027-02-01", "invalid_date_time"],
    ["text", "tomorrow", "invalid_date_time"],
  ])("refuses %s", (_case, value, code) => {
    expect(codeOf(() => resolveZonedDateTime(value, NEW_YORK))).toBe(code);
  });

  it.each(["", "Mars/Olympus", "+05:00", "America/New York"])(
    "refuses the time zone %j",
    (timeZone) => {
      expect(
        codeOf(() => resolveZonedDateTime("2027-01-04T15:00", timeZone)),
      ).toBe("invalid_time_zone");
    },
  );
});

describe("resolveMeetingWindow", () => {
  it("measures a meeting across the repeated hour in real time", () => {
    const { start, end } = resolveMeetingWindow({
      start: "2027-11-07T00:30",
      end: "2027-11-07T02:30",
      timeZone: NEW_YORK,
    });

    expect(end.utcMs - start.utcMs).toBe(3 * 60 * 60 * 1000);
  });

  it.each(["2027-01-04T15:00", "2027-01-04T14:59"])(
    "refuses a 15:00 meeting that ends at %s",
    (end) => {
      const window = { start: "2027-01-04T15:00", end, timeZone: NEW_YORK };

      expect(codeOf(() => resolveMeetingWindow(window))).toBe(
        "invalid_meeting_window",
      );
    },
  );
});

describe("deriveGoogleEventId", () => {
  it("gives the base32hex form of the request's SHA-256 hash", async () => {
    // From Python's base64.b32hexencode, in lower case and without padding.
    expect(await deriveGoogleEventId(ACCOUNT_ID, "request-1")).toBe(
      "dhblqpgskavg1mtabamhcrftspi0ufl7eqiu3manmgc01729mo4g",
    );
  });

  it("gives every request and account an ID of its own that Google accepts", async () => {
    const requests = Array.from({ length: 200 }, (_, index) => `r-${index}`);
    const ids = await Promise.all([
      ...requests.map((id) => deriveGoogleEventId(ACCOUNT_ID, id)),
      deriveGoogleEventId("d".repeat(64), "r-0"),
    ]);

    expect(new Set(ids).size).toBe(201);
    for (const id of ids) expect(id).toMatch(/^[0-9a-v]{52}$/);
  });

  it("refuses an empty request ID", async () => {
    await expect(deriveGoogleEventId(ACCOUNT_ID, "")).rejects.toMatchObject({
      code: "invalid_request",
    });
  });
});

describe("hashCalendarRequest", () => {
  const request: CalendarWriteRequest = {
    action: "create",
    title: "Intro call",
    window: resolveMeetingWindow({
      start: "2027-01-04T15:00",
      end: "2027-01-04T15:30",
      timeZone: NEW_YORK,
    }),
    guestContactIds: [2, 10, 1],
    addMeet: true,
  };

  it("ignores guest order, repeated guests and how the same time was written", async () => {
    const same = await hashCalendarRequest({
      ...request,
      title: " Intro call ",
      window: resolveMeetingWindow({
        start: "2027-01-04T15:00:00-05:00",
        end: "2027-01-04T15:30:00",
        timeZone: NEW_YORK,
      }),
      guestContactIds: [1, 2, 10, 2],
    });

    expect(same).toMatch(/^[0-9a-f]{64}$/);
    expect(same).toBe(await hashCalendarRequest(request));
  });

  it("changes with every field of the request", async () => {
    const changes: Partial<CalendarWriteRequest>[] = [
      {},
      { action: "move" },
      { title: "Follow-up" },
      {
        window: resolveMeetingWindow({
          start: "2027-01-04T15:00",
          end: "2027-01-04T16:00",
          timeZone: NEW_YORK,
        }),
      },
      {
        window: resolveMeetingWindow({
          start: "2027-01-04T15:00",
          end: "2027-01-04T15:30",
          timeZone: "America/Toronto",
        }),
      },
      { guestContactIds: [1, 2] },
      { addMeet: false },
      { meetingId: 1 },
      { expectedVersion: 1 },
      { expectedEtag: '"1"' },
    ];
    const hashes = await Promise.all(
      changes.map((change) => hashCalendarRequest({ ...request, ...change })),
    );

    expect(new Set(hashes).size).toBe(changes.length);
  });
});

describe("parseCalendarWriteMode", () => {
  const parse = (mode?: string, allowlist?: string) =>
    parseCalendarWriteMode(
      (name) =>
        ({
          GOOGLE_CALENDAR_WRITE_MODE: mode,
          GOOGLE_CALENDAR_TEST_ALLOWLIST: allowlist,
        })[name],
    );

  it.each([
    [undefined, "calendar_write_disabled"],
    ["", "calendar_write_disabled"],
    ["  ", "calendar_write_disabled"],
    ["on", "config_invalid"],
    ["LIVE", "config_invalid"],
  ])("refuses the mode %j", (mode, code) => {
    expect(
      codeOf(() => parse(mode, "a@example.invalid,b@example.invalid")),
    ).toBe(code);
  });

  it.each([
    undefined,
    "",
    "a@example.invalid",
    "a@example.invalid,A@example.invalid",
    "a@example.invalid,not-an-address",
    "a@example.invalid,b@example.invalid,",
    "a@example.invalid,b@example.invalid,c@example.invalid",
  ])("refuses test mode with the allowlist %j", (allowlist) => {
    expect(codeOf(() => parse("test", allowlist))).toBe("config_invalid");
  });

  it("accepts test mode with two addresses, and live mode", () => {
    expect(parse("test", "A@example.invalid, b@example.invalid")).toEqual({
      mode: "test",
      allowlist: ["a@example.invalid", "b@example.invalid"],
    });
    expect(parse(" live ")).toEqual(LIVE);
  });
});

describe("calendarWriter.ts", () => {
  it("loads only files in this repository", async () => {
    const external: string[] = [];
    await build({
      entryPoints: [path.join(import.meta.dirname, "calendarWriter.ts")],
      bundle: true,
      write: false,
      format: "esm",
      logLevel: "silent",
      plugins: [
        {
          name: "collect-external-imports",
          setup: ({ onResolve }) =>
            onResolve({ filter: /^[^./]/ }, ({ kind, path }) => {
              if (kind === "entry-point") return undefined;
              external.push(path);
              return { path, external: true };
            }),
        },
      ],
    });

    expect(external).toEqual([]);
  });
});

describe("with the database", () => {
  let database: PGlite;
  let accountId: string;

  beforeAll(async () => {
    database = await createTestDatabase();
    accountId = await toAccountId(MEMBER_EMAIL);
    await database.exec(`
      insert into auth.users (id, email) values ('${MEMBER}', '${MEMBER_EMAIL}');
      insert into public.fixture_runs (run_id) values ('${RUN}');
      insert into public.crm_google_accounts
        (account_id, account_email, owner_sales_id, capabilities, status, connected_at)
      select '${accountId}', '${MEMBER_EMAIL}', id, '{}', 'reconnect_needed', now()
      from public.sales where user_id = '${MEMBER}';
      insert into public.companies (id, name) overriding system value
      values (1, 'Synthetic Practice'), (2, 'Synthetic Clinic');
      insert into public.contact_channels (company_id, kind, value)
      values (1, 'email', 'Office@example.invalid');
      insert into public.contacts (id, last_name, company_id, email_jsonb, fixture_run_id) overriding system value
      values
        (${DIRECT}, 'Direct', 1, '[{"email": " Direct@Example.invalid "}]', null),
        (${TWO_ADDRESSES}, 'Two', 1, '[{"email": "office@example.invalid"}, {"email": "zoe@example.invalid"}, {"email": "ann@example.invalid"}]', null),
        (${DO_NOT_CONTACT}, 'Refused', 2, '[{"email": "refused@example.invalid"}]', null),
        (${SHARES_RESTRICTED_ADDRESS}, 'Shares', null, '[{"email": "REFUSED@example.invalid"}]', null),
        (${OFFICE_ONLY}, 'Office', 1, '[]', null),
        (${OFFICE_ADDRESS_AS_OWN}, 'Own', null, '[{"email": "office@example.invalid"}]', null),
        (${NO_EMAIL}, 'None', null, '[]', null),
        (${IN_RUN}, 'Run', null, '[{"email": "run@example.invalid"}]', '${RUN}');
      insert into public.contact_restrictions (contact_id, source, reason_code)
      values (${DO_NOT_CONTACT}, 'manual', 'requested');
      insert into crm_private.contact_merges (loser_id, winner_id)
      values (${MERGED_AWAY}, ${DO_NOT_CONTACT});
    `);
  }, DATABASE_TIMEOUT_MS);

  afterAll(() => database?.close());

  beforeEach(async () => {
    await database.exec("begin");
  });
  afterEach(async () => {
    await database.exec("rollback");
  });

  describe("resolveGuestChannels", () => {
    const resolve = (
      guests: readonly number[],
      mode: CalendarWriteMode = LIVE,
      run: string | null = null,
    ) =>
      resolveGuestChannels(
        guests,
        mode,
        (text, params) => database.query(text, params),
        run,
      );

    it("gives each guest's own address in the order of the request", async () => {
      expect(await resolve([TWO_ADDRESSES, DIRECT, TWO_ADDRESSES])).toEqual([
        { contactId: TWO_ADDRESSES, email: "ann@example.invalid" },
        { contactId: DIRECT, email: "direct@example.invalid" },
      ]);
    });

    it("allows a meeting without guests", async () => {
      expect(await resolve([])).toEqual([]);
    });

    it.each([
      ["a do-not-contact guest", DO_NOT_CONTACT, "guest_do_not_contact"],
      [
        "a guest merged into a do-not-contact one",
        MERGED_AWAY,
        "guest_do_not_contact",
      ],
      [
        "the address of a do-not-contact person",
        SHARES_RESTRICTED_ADDRESS,
        "guest_channel_restricted",
      ],
      [
        "a guest with only the office address",
        OFFICE_ONLY,
        "guest_shared_address_not_allowed",
      ],
      [
        "an office address saved as the guest's own",
        OFFICE_ADDRESS_AS_OWN,
        "guest_shared_address_not_allowed",
      ],
      ["a guest without an address", NO_EMAIL, "guest_no_direct_email"],
      ["an unknown guest", MISSING, "guest_not_found"],
      ["a guest of a fixture run", IN_RUN, "guest_not_found"],
    ])("refuses %s, also next to an allowed guest", async (_case, id, code) => {
      await expect(resolve([DIRECT, id])).rejects.toMatchObject({ code });
    });

    it("refuses a restricted contact that is still on the record after a merge", async () => {
      await database.exec(
        `insert into crm_private.contact_merges values (${DIRECT}, ${DO_NOT_CONTACT})`,
      );

      await expect(resolve([DIRECT])).rejects.toMatchObject({
        code: "guest_do_not_contact",
      });
    });

    it("refuses an address that the guest no longer uses", async () => {
      await database.exec(
        `update public.contacts set email_jsonb = '[]' where id = ${DIRECT}`,
      );

      await expect(resolve([DIRECT])).rejects.toMatchObject({
        code: "guest_shared_address_not_allowed",
      });
    });

    it("keeps guests and office addresses inside the fixture run", async () => {
      await database.exec(
        `insert into public.contact_channels (company_id, kind, value) values (1, 'email', 'run@example.invalid')`,
      );

      expect(await resolve([IN_RUN], LIVE, RUN)).toEqual([
        { contactId: IN_RUN, email: "run@example.invalid" },
      ]);
      await expect(resolve([DIRECT], LIVE, RUN)).rejects.toMatchObject({
        code: "guest_not_found",
      });
    });

    describe("with a mailbox that two contacts share", () => {
      const FIRST = 41;
      const SECOND = 42;
      const MAILBOX = "frontdesk@example.invalid";

      beforeEach(async () => {
        await database.exec(`
          insert into public.companies (id, name) overriding system value
          values (21, 'Synthetic Shared Practice');
          insert into public.contacts (id, last_name, company_id, email_jsonb) overriding system value
          values (${FIRST}, 'First', 21, '[]'), (${SECOND}, 'Second', 21, '[]');
          insert into public.contact_channels (contact_id, kind, value)
          values (${FIRST}, 'email', '${MAILBOX}'), (${SECOND}, 'email', 'FRONTDESK@example.invalid');
        `);
      });

      it.each<[string, CalendarWriteMode]>([
        ["live", LIVE],
        ["test", { mode: "test", allowlist: [MAILBOX, "x@example.invalid"] }],
      ])("refuses both contacts in %s mode", async (_name, mode) => {
        for (const id of [FIRST, SECOND]) {
          await expect(resolve([id], mode)).rejects.toMatchObject({
            code: "guest_shared_address_not_allowed",
          });
        }
      });

      it("refuses it when one contact has it on the record instead", async () => {
        await database.exec(`
          delete from public.contact_channels where contact_id = ${SECOND};
          update public.contacts set email_jsonb = '[{"email": "${MAILBOX}"}]' where id = ${SECOND};
        `);

        await expect(resolve([FIRST])).rejects.toMatchObject({
          code: "guest_shared_address_not_allowed",
        });
      });

      it("still refuses it after the other contact's entry is retired", async () => {
        await database.exec(
          `update public.contact_channels set retired_at = now() where contact_id = ${SECOND}`,
        );

        await expect(resolve([FIRST])).rejects.toMatchObject({
          code: "guest_shared_address_not_allowed",
        });
      });

      it("picks the address that only the guest has", async () => {
        await database.exec(
          `insert into public.contact_channels (contact_id, kind, value) values (${FIRST}, 'email', 'unique@example.invalid')`,
        );

        expect(await resolve([FIRST])).toEqual([
          { contactId: FIRST, email: "unique@example.invalid" },
        ]);
      });
    });

    it("allows an address that only a contact of another fixture run also has", async () => {
      await database.exec(
        `update public.contacts set email_jsonb = '[{"email": "direct@example.invalid"}]' where id = ${IN_RUN}`,
      );

      expect(await resolve([DIRECT])).toEqual([
        { contactId: DIRECT, email: "direct@example.invalid" },
      ]);
    });

    it("allows only allowlisted guests in test mode", async () => {
      expect(await resolve([DIRECT], TEST)).toEqual([
        { contactId: DIRECT, email: "direct@example.invalid" },
      ]);
      await expect(
        resolve([DIRECT, TWO_ADDRESSES], TEST),
      ).rejects.toMatchObject({ code: "guest_not_allowlisted" });
    });

    it("refuses more than 10 guests and IDs that are not contact IDs", async () => {
      const eleven = Array.from({ length: 11 }, (_, index) => index + 1);

      await expect(resolve(eleven)).rejects.toMatchObject({
        code: "too_many_guests",
      });
      for (const id of [0, -1, 1.5, NaN]) {
        await expect(resolve([id])).rejects.toMatchObject({
          code: "invalid_request",
        });
      }
    });
  });

  describe("calendar write tables", () => {
    const TABLES = ["calendar_meeting_links", "calendar_write_requests"];

    const errorCodeOf = async (sql: string) => {
      await database.exec("savepoint attempt");
      const code = await database.exec(sql).then(
        () => "no error",
        (error) => error.constraint ?? error.code,
      );
      await database.exec("rollback to savepoint attempt");
      return code;
    };

    const insertInto = (table: string, values: Record<string, unknown>) => {
      const literals = Object.values(values).map((value) =>
        value === null ? "null" : `'${value}'`,
      );
      return `insert into crm_private.${table} (${Object.keys(values).join(", ")}) values (${literals.join(", ")});`;
    };

    const addRequest = (values: Record<string, unknown> = {}) =>
      insertInto("calendar_write_requests", {
        owner_sales_id: 1,
        account_id: accountId,
        action: "create",
        request_id: "request-1",
        request_hash: REQUEST_HASH,
        google_event_id: EVENT_ID,
        state: "pending",
        ...values,
      });

    const addLink = (values: Record<string, unknown> = {}) =>
      insertInto("calendar_meeting_links", {
        meeting_key: MEETING_KEY,
        account_id: accountId,
        google_event_id: EVENT_ID,
        ...values,
      });

    it("gives API roles nothing but the fixture marker for service_role", async () => {
      const { rows: security } = await database.query(`
        select relname, relrowsecurity,
          (select count(*)::int from pg_policy where polrelid = pg_class.oid) as policies
        from pg_class
        where relnamespace = 'crm_private'::regnamespace and relname = any ('{${TABLES}}') order by 1
      `);
      const { rows: grants } = await database.query(`
        select distinct grantee, privilege_type, column_name
        from information_schema.column_privileges
        where table_schema = 'crm_private' and table_name = any ('{${TABLES}}')
          and grantee in ('PUBLIC', 'anon', 'authenticated', 'service_role')
      `);
      const { rows: deletes } = await database.query(`
        select role, name from unnest('{anon,authenticated,service_role}'::text[]) as role, unnest('{${TABLES}}'::text[]) as name
        where has_table_privilege(role, 'crm_private.' || name, 'delete, truncate, trigger')
          or has_sequence_privilege(role, 'crm_private.calendar_write_requests_id_seq', 'usage, select, update')
      `);

      expect(security).toEqual(
        TABLES.map((relname) => ({
          relname,
          relrowsecurity: true,
          policies: 0,
        })),
      );
      expect(grants).toEqual([
        {
          grantee: "service_role",
          privilege_type: "SELECT",
          column_name: "fixture_run_id",
        },
      ]);
      expect(deletes).toEqual([]);
    });

    it("records a request once for each owner, action and fixture run", async () => {
      await database.exec(addRequest());

      expect(await errorCodeOf(addRequest())).toBe(
        "calendar_write_requests_request_key",
      );
      expect(await errorCodeOf(addRequest({ action: "cancel" }))).toBe(
        "no error",
      );
      expect(await errorCodeOf(addRequest({ fixture_run_id: RUN }))).toBe(
        "no error",
      );
    });

    it("links a meeting to one event on each account and fixture run", async () => {
      await database.exec(addLink({ google_etag: '"1"' }));

      expect(await errorCodeOf(addLink())).toBe(
        "calendar_meeting_links_meeting_account_key",
      );
      expect(await errorCodeOf(addLink({ fixture_run_id: RUN }))).toBe(
        "no error",
      );
    });

    it.each([
      ["a create without an event ID", { google_event_id: null }],
      ["a settled time on a pending request", { settled_at: "2027-01-04" }],
      ["a success without a settled time", { state: "succeeded" }],
      [
        "an unknown result without a code",
        { state: "unknown", settled_at: "2027-01-04" },
      ],
      [
        "a success with a failure code",
        { state: "succeeded", settled_at: "2027-01-04", failure_code: "x" },
      ],
      ["an unknown action", { action: "copy" }],
      ["a line break in the request ID", { request_id: "a\nb" }],
      ["a path in the event ID", { google_event_id: "../calendars" }],
      ["a hash that is not SHA-256", { request_hash: "abc" }],
      ["a guest hash that is not SHA-256", { guest_emails_hash: "abc" }],
    ])("refuses %s", async (_case, values) => {
      expect(await errorCodeOf(addRequest(values))).toMatch(
        /^calendar_write_requests_\w+_check$/,
      );
    });

    it.each([
      ["a line break in the etag", { google_etag: '"1"\r\nX-Header: 1' }],
      ["a path in the event ID", { google_event_id: "events/other" }],
      ["a malformed meeting key", { meeting_key: "key" }],
    ])("refuses a link with %s", async (_case, values) => {
      expect(await errorCodeOf(addLink(values))).toMatch(
        /^calendar_meeting_links_\w+_check$/,
      );
    });

    it("accepts every settled state", async () => {
      const settled_at = "2027-01-04";
      await database.exec(
        [
          addRequest({ request_id: "1", state: "succeeded", settled_at }),
          ...["failed", "unknown"].map((state) =>
            addRequest({
              request_id: state,
              state,
              settled_at,
              failure_code: "google_rejected",
            }),
          ),
        ].join("\n"),
      );
    });
  });
});
