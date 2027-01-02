import type { PGlite } from "@electric-sql/pglite";
import { createTestDatabase } from "../mcp/testDatabase.ts";
import { captureGmailPage } from "./gmailCapture.ts";
import { toAccountId } from "./googleConsent.ts";
import { holdForReview } from "./matchActivity.ts";

const SALES = "sales@example.test";
const FOUNDER = "founder@example.test";
const JANE = "jane@clinic.example.test";
const OFFICE = "office@clinic.example.test";
const COMPANY_ID = 301;
const JANE_ID = 101;
const OMAR_ID = 102;
const SALE_ID = 201;
const SALE_USER_ID = "00000000-0000-4000-8000-000000000201";
const RECEIVED_AT = "2026-01-05T10:00:00.000Z";
const SUBJECT = "Pricing call";
const REASON = "Omar confirmed by phone that he wrote it";
const LABELS_BEFORE_PT =
  "in out new old our my your his her their the am pm".split(" ");
const SENSITIVE_SUBJECTS = [
  "Room 12 Pt Synthetic Person",
  "01/02/2027 Pt Synthetic Person",
  "Inpatient name: Synthetic Person",
  "Outpatient name: Synthetic Person",
  "3pm Pt on file, full name: Synthetic Person",
  "3pm Pt on file: Synthetic Person",
  "Inpatient services rendered to Synthetic Person",
  "Outpatient billing for Synthetic Person",
  "3pmPt on file: Synthetic Person",
  "3pm P.T. on file: Synthetic Person",
  "3pm NEWPT on file: Synthetic Person",
  "3pm newpt on file: Synthetic Person",
  "Synthetic Person is our 3pm Pt",
  "Re: Synthetic Person's outpatient billing",
  "eClaim number 998877",
  "3pm OURPTSynthetic Person",
  "3pm ourptSynthetic Person",
  "3pm OURPTSYNTHETIC Person",
  "3pm ourptsynthetic Person",
  "3pm OurPtSynthetic Person",
];
const LOOKALIKE_SUBJECTS = [
  "Sales Ⓢⓨⓝⓣⓗⓔⓣⓘⓒ Ⓟⓔⓡⓢⓞⓝ",
  "Sales ２０２７",
  "Sales ②⓪②⑦",
  "Demo 🎉",
  "Demo 🎉 next week → pricing",
];
// Only the capture screen refuses these, not crm_private.is_email_subject.
const UNLISTED_LABEL_SUBJECTS = [
  "3pm ESTPTSynthetic Person",
  "Biopsy results for Synthetic Person",
  "Follow-up: Quick, Synthetic",
  "Quick's MRI",
  "Follow-up: Sales, Synthetic",
  "Deck's MRI",
  "Follow-up: Deck, April 12/31/1990",
  "Follow-up: Sales, June 09:30",
  "Sales June 09:30",
  "Follow-up: Deck April 12. 03. 1990",
  "Sales June 09. 11. 1990",
  "Sales June 09 11 1990",
  "Sales June 09, 11, 1990",
  "Sales June 09 11:30 03",
  "Sales June 09, 2027 03",
  "Sales June 09 3pm 11",
  "Sales June 09 3pm11",
  "Sales June 09, 2027\u00bd",
  "Sales June 09 \uff11\uff11 \uff11\uff19\uff19\uff10",
  "Claim review #\uff19\uff19\uff18\uff18\uff17\uff17",
  "Claim review #\u0669\u0669\u0668\u0668\u0667\u0667",
  "Follow-up: Deck\u060c April 12",
  "Follow-up: Deck\uff64 April 12",
  "Sales June 09 99:30",
  "Sales June 09 37pm",
  "Demo June 1, 29:30",
  "Demo June 1, 15pm",
  "Sales 🅢🅨🅝🅣🅗🅔🅣🅘🅒",
  "Sales 🇯 🇦 🇳 🇪",
  "Sales ⠚⠁⠝⠑",
  ...LOOKALIKE_SUBJECTS,
];
const SALES_SUBJECTS = [
  SUBJECT,
  "Demo at 3pm PT",
  "Demo Tuesday 3:30 p.m. (PT)",
  "Demo 15:30 PT on Tuesday",
  "3pm PT demo",
  "Call 3pm PT / 6pm ET",
  "Fwd: RE: Demo at 3pm P.T.",
  "Outpatient billing in 2027",
  "Re: Inpatient and outpatient billing",
  "Outpatient billing call at 3:30pm",
  "Outpatient billing demo on 01/12/2027 at 3 p.m. PT",
  "Intro call with your outpatient billing team",
  "Pricing for claim reviews",
  "eClaim reviews",
  "Attempt 2: receipt for the ChatGPT script",
  "ATTEMPT 2: RECEIPT FOR THE CHATGPT SCRIPT",
  "CPT codes and prompt payment",
  "Concept deck for your billing dept",
  "PTO policy and PTAN setup",
  "Our PTO policy",
  "Pricing review on 12 Sept",
  "Pricing review on April 12, 2027",
  "Demo June 1, 3pm PT",
  "Demo June 1 15:30 PT",
  "Demo June 1, 12:30pm PT",
  "Demo June 1 23:59 PT",
  "NeoBank pricing for 2027",
  "Subscription options for Q1",
  "Description of our options",
  "Herpetology clinic intro",
  "Demo \u2013 June 1",
  "a".repeat(200),
];

type Fields = {
  id?: string;
  from?: string;
  to?: string;
  cc?: string;
  at?: string;
  subject?: string;
  messageId?: string;
};

type Target = { contactId?: number; companyId?: number; reason?: string };

const message = ({
  id = "18c0000000000001",
  from = OFFICE,
  to = SALES,
  cc,
  at = RECEIVED_AT,
  subject = SUBJECT,
  messageId = "<reply@mail.example.test>",
}: Fields = {}) => ({
  id,
  labelIds: ["INBOX"],
  internalDate: String(Date.parse(at)),
  payload: {
    headers: [
      { name: "From", value: from },
      { name: "To", value: to },
      ...(cc ? [{ name: "Cc", value: cc }] : []),
      { name: "Message-ID", value: messageId },
      { name: "Subject", value: subject },
    ],
  },
});

let database: PGlite;

const query = (text: string, params: unknown[]) => database.query(text, params);

const rowsOf = async (sql: string) =>
  (await database.query<Record<string, unknown>>(sql)).rows;

beforeAll(async () => {
  database = await createTestDatabase();
  await database.exec(`
    insert into public.companies (id, name, logo) values (${COMPANY_ID}, 'Synthetic Clinic', '{}');
    insert into public.contacts (id, first_name, last_name, company_id, email_jsonb) values
      (${JANE_ID}, 'Jane', 'Synthetic', ${COMPANY_ID}, '[{"email": "${JANE}"}, {"email": "${OFFICE}"}]'),
      (${OMAR_ID}, 'Omar', 'Synthetic', ${COMPANY_ID}, '[{"email": "${OFFICE}"}]');
    insert into auth.users (id, email) values ('${SALE_USER_ID}', '${SALES}');
    update public.sales set id = ${SALE_ID} where email = '${SALES}';
  `);
}, 120_000);

afterAll(() => database?.close());

beforeEach(() => database.exec("begin"));

afterEach(() => database.exec("rollback"));

const capture = async (fields: Fields = {}, accountEmail = SALES) => {
  const accountId = await toAccountId(accountEmail);
  return captureGmailPage(
    {
      stream: { accountEmail, accountId, source: "gmail" },
      events: [
        {
          eventKey: "event-1",
          providerItemId: "item-1",
          payload: message(fields),
        },
      ],
      designatedAccounts: [SALES, FOUNDER],
    },
    query,
    holdForReview,
  );
};

const asMember = async (sql: string, params: unknown[]) => {
  await database.exec(`
    savepoint member;
    select set_config('request.jwt.claims', '{"sub": "${SALE_USER_ID}", "role": "authenticated"}', true);
    set local role authenticated;
  `);
  try {
    const { rows } = await database.query<Record<string, unknown>>(sql, params);
    await database.exec(
      "reset role; select set_config('request.jwt.claims', '', true); release member",
    );
    return rows[0];
  } catch (error) {
    await database.exec("rollback to member; release member");
    throw error;
  }
};

const queueItems = () =>
  rowsOf("select * from public.crm_match_queue order by id");
const events = () =>
  rowsOf("select * from public.crm_activity_events order by id");
const deals = () => rowsOf("select * from public.deals order by id");
const participantIds = async () =>
  (
    await rowsOf(
      `select contact_id from public.crm_activity_participants
       where contact_id is not null order by contact_id`,
    )
  ).map(({ contact_id }) => contact_id);

const resolve = async ({
  contactId,
  companyId,
  reason = REASON,
}: Target = {}) => {
  const [{ id }] = await queueItems();
  return asMember("select * from public.resolve_crm_match($1, $2, $3, $4)", [
    id,
    contactId ?? null,
    companyId ?? null,
    reason,
  ]);
};

const log = async (
  name: "log_crm_activity" | "log_crm_interest",
  fields: Record<string, unknown> = {},
) => {
  const [{ source_event_id }] = await queueItems();
  return asMember(`select * from public.${name}($1::text::jsonb)`, [
    JSON.stringify({
      source: "gmail",
      source_event_id,
      channel: "email",
      direction: "inbound",
      occurred_at: RECEIVED_AT,
      summary: "Received a sales email",
      contact_id: OMAR_ID,
      ...fields,
    }),
  ]);
};

describe("an email that names no single person", () => {
  it.each([
    ["from", {}, "inbound", "Received a sales email"],
    ["to", { from: SALES, to: OFFICE }, "outbound", "Sent a sales email"],
  ])(
    "holds one unresolved item for an email %s an address two providers share",
    async (_case, fields, direction, summary) => {
      const first = await capture(fields);
      const second = await capture(fields);

      expect([first, second]).toMatchObject([
        { logged: 0, held: 1 },
        { logged: 0, held: 1 },
      ]);
      expect(await queueItems()).toMatchObject([
        {
          source: "gmail",
          source_event_id: expect.stringMatching(/^[0-9a-f]{64}$/),
          channel: "email",
          direction,
          occurred_at: new Date(RECEIVED_AT),
          summary,
          subject: SUBJECT,
          source_url: "https://mail.google.com/mail/u/0/#all/18c0000000000001",
          resolved_at: null,
          event_id: null,
        },
      ]);
      expect(await events()).toEqual([]);
      expect(await deals()).toEqual([]);
    },
  );

  it.each([
    "Patient name: Synthetic Person",
    "Patient full name: Synthetic Person",
    "The claim number is 998877",
    ...SENSITIVE_SUBJECTS,
    ...UNLISTED_LABEL_SUBJECTS,
  ])("holds and resolves an email without its subject %j", async (subject) => {
    const first = await capture({ subject });
    const second = await capture({ subject });
    const held = await queueItems();
    await resolve({ contactId: JANE_ID });

    const logged = await events();
    expect([first, second]).toMatchObject([
      { logged: 0, held: 1 },
      { logged: 0, held: 1 },
    ]);
    expect(held).toMatchObject([{ subject: null, resolved_at: null }]);
    expect(logged).toMatchObject([{ subject: null, contact_id: JANE_ID }]);
    expect(JSON.stringify([held, logged, await queueItems()])).not.toMatch(
      /Synthetic|Person|998877|MRI|April|June/,
    );
  });

  it.each([...SENSITIVE_SUBJECTS, ...UNLISTED_LABEL_SUBJECTS])(
    "logs a direct reply once without its subject %j",
    async (subject) => {
      const first = await capture({ from: JANE, subject });
      const second = await capture({ from: JANE, subject });

      const logged = await events();
      expect([first, second]).toMatchObject([
        { logged: 1, already_logged: 0, held: 0 },
        { logged: 0, already_logged: 1, held: 0 },
      ]);
      expect(logged).toMatchObject([{ subject: null, contact_id: JANE_ID }]);
      expect(JSON.stringify(logged)).not.toMatch(
        /Synthetic|Person|998877|MRI|April|June/,
      );
    },
  );

  it.each(LOOKALIKE_SUBJECTS)(
    "keeps %j off the timeline but not its emails",
    async (subject) => {
      await capture({ subject });
      await resolve({ contactId: JANE_ID });
      await capture({
        from: JANE,
        subject,
        id: "18c0000000000002",
        messageId: "<direct@mail.example.test>",
      });

      const entries = await rowsOf(
        `select contact_id, subject from public.contact_timeline
         where event_id is not null`,
      );

      expect(entries).toEqual([
        { contact_id: JANE_ID, subject: null },
        { contact_id: JANE_ID, subject: null },
      ]);
    },
  );

  it.each(SALES_SUBJECTS)("keeps the sales subject %j", async (subject) => {
    await capture({ from: JANE, subject });

    expect(await events()).toMatchObject([{ subject }]);
  });

  it("fills the subject of an open item when the email is captured again", async () => {
    await capture();
    await database.exec("update public.crm_match_queue set subject = null");
    const [before] = await queueItems();

    await capture();

    expect(before.subject).toBeNull();
    expect(await queueItems()).toEqual([{ ...before, subject: SUBJECT }]);
  });

  it.each([
    ["a line break", "Pricing\ncall"],
    ["201 characters", "a".repeat(201)],
    ["a patient name", "Patient name: Synthetic Person"],
    ["a patient name joined to its label", "3pm OURPTSYNTHETIC Person"],
    ["an unlabelled claim number", "The claim number is 998877"],
  ])("refuses a held subject with %s", async (_case, subject) => {
    await capture();

    await expect(
      database.query("update public.crm_match_queue set subject = $1", [
        subject,
      ]),
    ).rejects.toMatchObject({
      code: "23514",
      constraint: "crm_match_queue_subject_check",
    });
  });

  it("refuses a subject on a held meeting", async () => {
    await capture();

    await expect(
      database.query(
        `update public.crm_match_queue
         set source = 'google_calendar', channel = 'meeting', source_url = null, subject = $1`,
        [SUBJECT],
      ),
    ).rejects.toMatchObject({
      code: "23514",
      constraint: "crm_match_queue_subject_check",
    });
  });

  it("logs a direct unique reply for one person", async () => {
    const report = await capture({ from: JANE });

    expect(report).toMatchObject({ logged: 1, held: 0 });
    expect(await events()).toMatchObject([{ contact_id: JANE_ID }]);
    expect(await queueItems()).toEqual([]);
    expect(await deals()).toEqual([]);
  });

  it.each([
    ["log_crm_activity", {}],
    ["log_crm_interest", { interest: "expressed" }],
  ] as const)("refuses %s for an open item", async (name, fields) => {
    await capture();

    await expect(log(name, fields)).rejects.toMatchObject({
      hint: "crm_match_unresolved",
    });

    expect(await events()).toEqual([]);
    expect(await deals()).toEqual([]);
    expect(await queueItems()).toMatchObject([{ resolved_at: null }]);
  });

  it("would be logged to a guessed person if a shared address matched its first contact", async () => {
    await database.exec(`
      create or replace view public.email_reply_matches with (security_invoker = on) as
      select entry.channel_key as email, min(entry.contact_id) as contact_id, contact.fixture_run_id
      from public.contact_channel_entries entry
      join public.contacts contact on contact.id = entry.contact_id
      where entry.kind = 'email'
      group by entry.channel_key, contact.fixture_run_id;
    `);

    const report = await capture();

    expect(report).toMatchObject({ logged: 1, held: 0 });
    expect(await events()).toMatchObject([{ contact_id: JANE_ID }]);
    expect(await queueItems()).toEqual([]);
  });
});

describe("email subject rule", () => {
  const isEmailSubject = async (subject: string) => {
    const { rows } = await database.query<{ accepted: boolean }>(
      "select crm_private.is_email_subject($1) as accepted",
      [subject],
    );
    return rows[0].accepted;
  };

  it.each(SALES_SUBJECTS)("accepts %j", async (subject) => {
    expect(await isEmailSubject(subject)).toBe(true);
  });

  it.each([
    "Synthetic Person OURPTSYNTHETIC",
    "Outpatient billing for April",
    ...LABELS_BEFORE_PT.flatMap((label) => [
      `3pm ${label}ptsynthetic Person`,
      `3pm ${label.toUpperCase()}PTSYNTHETIC Person`,
    ]),
    ...SENSITIVE_SUBJECTS,
    "Patient name: Synthetic Person",
    "The claim number is 998877",
    "Claim #998877",
    "Pricing\ncall",
    "Pricing\r\ncall",
    "Pricing\u2028call",
    "Pricing\u0007call",
    "a".repeat(201),
    " ",
  ])("refuses %j", async (subject) => {
    expect(await isEmailSubject(subject)).toBe(false);
  });
});

describe("a subject on a logged activity", () => {
  const setSubject = (channel: string, subject: string) =>
    database.query(
      "update public.crm_activity_events set channel = $1, subject = $2",
      [channel, subject],
    );

  it("is stored for an email", async () => {
    await capture({ from: JANE });

    expect(await events()).toMatchObject([{ subject: SUBJECT }]);
  });

  it.each([
    ["a channel other than email", "note", SUBJECT],
    ["201 characters", "email", "a".repeat(201)],
    ["a line break", "email", "Pricing\ncall"],
    ["a sensitive summary detail", "email", "MRN 12345"],
    ["a patient name", "email", "3pm OURPTSYNTHETIC Person"],
    ["a claim number", "email", "The claim number is 998877"],
  ])("is refused with %s", async (_case, channel, subject) => {
    await capture({ from: JANE });

    await expect(setSubject(channel, subject)).rejects.toMatchObject({
      code: "23514",
      constraint: "crm_activity_events_email_subject_check",
    });
  });
});

describe("a subject from a CRM member", () => {
  it("is refused when logging an activity", async () => {
    const logActivity = (fields: Record<string, unknown>) =>
      asMember("select * from public.log_crm_activity($1::text::jsonb)", [
        JSON.stringify({
          source: "gmail",
          source_event_id: "a".repeat(64),
          channel: "email",
          direction: "inbound",
          occurred_at: RECEIVED_AT,
          summary: "Received a sales email",
          contact_id: OMAR_ID,
          ...fields,
        }),
      ]);

    await expect(logActivity({ subject: SUBJECT })).rejects.toMatchObject({
      code: "22023",
      hint: "crm_activity_invalid",
    });

    expect(await logActivity({})).toMatchObject({ replayed: false });
  });

  it.each(["crm_activity_events", "crm_match_queue"])(
    "is refused as a direct write to %s",
    async (table) => {
      await expect(
        asMember(`update public.${table} set subject = $1`, [SUBJECT]),
      ).rejects.toMatchObject({ code: "42501" });
    },
  );
});

describe("resolving a held email", () => {
  it.each([
    [
      "a practice",
      { companyId: COMPANY_ID },
      { contact_id: null, company_id: COMPANY_ID },
      [],
    ],
    [
      "a person",
      { contactId: OMAR_ID },
      { contact_id: OMAR_ID, company_id: null },
      [OMAR_ID],
    ],
  ])("resolves an item to %s", async (_case, target, subject, participants) => {
    await capture();

    const result = await resolve(target);

    const [event, ...otherEvents] = await events();
    expect(otherEvents).toEqual([]);
    expect(event).toMatchObject({
      ...subject,
      subject: SUBJECT,
      occurred_at: new Date(RECEIVED_AT),
      actor_type: "human",
      actor_sales_id: SALE_ID,
    });
    expect(result).toEqual({ event_id: event.id, replayed: false });
    expect(await participantIds()).toEqual(participants);
    expect(await queueItems()).toMatchObject([
      {
        event_id: event.id,
        subject: SUBJECT,
        resolved_contact_id: subject.contact_id,
        resolved_company_id: subject.company_id,
        reason: REASON,
        resolved_by_user_id: SALE_USER_ID,
        resolved_by_sales_id: SALE_ID,
        resolved_at: expect.any(Date),
      },
    ]);
    expect(await deals()).toEqual([]);
  });

  it("keeps the first resolution on a repeat, a different target and a mailbox replay", async () => {
    await capture();
    const { event_id } = await resolve({ contactId: OMAR_ID });
    const before = [await events(), await queueItems(), await deals()];

    const repeat = await resolve({
      contactId: OMAR_ID,
      reason: "Another reason",
    });
    for (const target of [{ contactId: JANE_ID }, { companyId: COMPANY_ID }]) {
      await expect(resolve(target)).rejects.toMatchObject({
        code: "23505",
        hint: "crm_match_conflict",
      });
    }
    await capture();
    const laterCopy = await capture(
      {
        id: "18d0000000000002",
        cc: `${JANE}, ${FOUNDER}`,
        at: "2026-01-05T10:00:07.000Z",
      },
      FOUNDER,
    );

    expect(repeat).toEqual({ event_id, replayed: true });
    expect(laterCopy).toMatchObject({ already_logged: 1, held: 0 });
    expect([await events(), await queueItems(), await deals()]).toEqual(before);
    expect(await participantIds()).toEqual([JANE_ID, OMAR_ID]);
  });

  it("keeps a resolved item as it was when the email is captured again", async () => {
    await capture();
    await resolve({ contactId: OMAR_ID });
    await database.exec("update public.crm_match_queue set subject = null");
    const before = await queueItems();

    await capture();

    expect(await queueItems()).toEqual(before);
  });

  it("opens one deal when interest is logged twice after resolution", async () => {
    await capture();
    await resolve({ contactId: OMAR_ID });
    const dealsBeforeInterest = await deals();

    const first = await log("log_crm_interest", { interest: "expressed" });
    const second = await log("log_crm_interest", { interest: "expressed" });

    expect(dealsBeforeInterest).toEqual([]);
    expect(first).toMatchObject({ replayed: false });
    expect(second).toEqual({ ...first, replayed: true });
    expect(await deals()).toMatchObject([
      { id: first.deal_id, contact_ids: [OMAR_ID] },
    ]);
  });

  it("does not reopen an item whose event is gone", async () => {
    await capture();
    await resolve({ contactId: OMAR_ID });
    await database.exec("delete from public.crm_activity_events");

    await capture({ id: "18d0000000000002" }, FOUNDER);

    expect(await queueItems()).toMatchObject([
      { event_id: null, resolved_contact_id: OMAR_ID, reason: REASON },
    ]);
    expect(await events()).toEqual([]);
  });

  it.each([
    [
      "person",
      { contactId: OMAR_ID },
      { contact_id: OMAR_ID },
      `delete from public.contacts where id = ${OMAR_ID}`,
      1,
    ],
    [
      "practice",
      { companyId: COMPANY_ID },
      { contact_id: null, company_id: COMPANY_ID },
      `update public.contacts set company_id = null;
       delete from public.companies where id = ${COMPANY_ID}`,
      0,
    ],
  ])(
    "keeps the first decision after the chosen %s is deleted",
    async (_case, target, subject, deletion, dealCount) => {
      await capture();
      await resolve(target);
      const interest = { contact_id: JANE_ID, interest: "expressed" };
      await log("log_crm_interest", interest);
      expect(await events()).toMatchObject([subject]);
      expect(await deals()).toHaveLength(dealCount);
      await database.exec(deletion);
      const itemsAfterDeletion = await queueItems();
      const dealsAfterDeletion = await deals();

      for (const [name, fields] of [
        ["log_crm_interest", interest],
        ["log_crm_activity", { contact_id: JANE_ID }],
      ] as const) {
        await expect(log(name, fields)).rejects.toMatchObject({
          hint: "crm_match_resolved",
        });
      }
      const repeat = await resolve(target);
      await capture({ id: "18d0000000000002", from: JANE }, FOUNDER);

      expect(repeat).toEqual({ event_id: null, replayed: true });
      expect(await events()).toEqual([]);
      expect(await deals()).toEqual(dealsAfterDeletion);
      expect(await queueItems()).toEqual(itemsAfterDeletion);
      expect(itemsAfterDeletion).toMatchObject([
        {
          event_id: null,
          resolved_contact_id: target.contactId ?? null,
          resolved_company_id: target.companyId ?? null,
          reason: REASON,
          resolved_by_user_id: SALE_USER_ID,
        },
      ]);
    },
  );
});
