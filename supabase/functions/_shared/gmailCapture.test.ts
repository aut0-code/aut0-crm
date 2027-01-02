import type { PGlite } from "@electric-sql/pglite";
import { createTestDatabase } from "../mcp/testDatabase.ts";
import {
  captureGmailPage,
  translateGmailPage,
  type EmailActivity,
  type GmailPage,
} from "./gmailCapture.ts";
import { SALES_WORD } from "./emailSubjectWords.ts";
import { fillSubjects } from "./gmailCaptureStore.ts";
import { toAccountId } from "./googleConsent.ts";
import { createSqlSyncCursorStore, runGoogleSync } from "./googleSync.ts";
import { validateSalesSummary } from "./salesPrivacy.ts";

const SALES = "sales@example.test";
const FOUNDER = "founder@example.test";
const JANE = "jane@clinic.example.test";
const OMAR = "omar@clinic.example.test";
const FRONT_DESK = "frontdesk@clinic.example.test";
const STRANGER = "stranger@elsewhere.example.test";
const MARKER = "SYNTH-SENSITIVE";
const JANE_ID = 101;
const OMAR_ID = 102;
const SALE_ID = 201;
const SALE_USER_ID = "00000000-0000-4000-8000-000000000201";
const FIXTURE_CONTACT_ID = 502;
const FIXTURE_RUN = "scope-check";
const THREAD_ID = "18c0000000000001";
const DESIGNATED = [SALES, FOUNDER];

type Fields = {
  id?: string;
  from?: string;
  to?: string;
  cc?: string;
  messageId?: string | null;
  at?: string;
  labelIds?: string[];
  subject?: string;
  headers?: { name: string; value: string }[];
};

const message = ({
  id = THREAD_ID,
  from = JANE,
  to = SALES,
  cc,
  messageId = `<${id}@mail.example.test>`,
  at = "2026-01-05T10:00:00.000Z",
  labelIds = ["INBOX", "Label_sales"],
  subject = `${MARKER} claim #998877`,
  headers = [],
}: Fields = {}) => ({
  id,
  threadId: THREAD_ID,
  labelIds,
  internalDate: String(Date.parse(at)),
  snippet: `${MARKER} snippet MRN 00012345`,
  payload: {
    headers: [
      { name: "From", value: from },
      { name: "To", value: to },
      ...(cc ? [{ name: "Cc", value: cc }] : []),
      ...(messageId ? [{ name: "Message-ID", value: messageId }] : []),
      { name: "Subject", value: subject },
      ...headers,
    ],
    body: { data: `${MARKER} body, patient: Synthetic Person` },
    parts: [{ filename: `${MARKER}.pdf`, body: { attachmentId: MARKER } }],
  },
});

const pageOf = async (
  payloads: unknown[],
  accountEmail = SALES,
): Promise<GmailPage> => {
  const accountId = await toAccountId(accountEmail);
  return {
    stream: { accountEmail, accountId, source: "gmail" },
    events: payloads.map((payload, index) => ({
      eventKey: `${accountId.slice(0, 8)}${index}`,
      providerItemId: `item-${index}`,
      payload,
    })),
    designatedAccounts: DESIGNATED,
  };
};

let database: PGlite;

const query = (text: string, params: unknown[]) => database.query(text, params);

beforeAll(async () => {
  database = await createTestDatabase();
  await database.exec(`
    insert into public.companies (id, name, logo) values (301, 'Synthetic Clinic', '{}');
    insert into public.contacts (id, first_name, last_name, company_id, email_jsonb) values
      (${JANE_ID}, 'Jane', 'Synthetic', 301, '[{"email": "${JANE}", "type": "Work"}]'),
      (${OMAR_ID}, 'Omar', 'Synthetic', 301, '[{"email": "${OMAR}", "type": "Work"}]');
    insert into public.contact_channels (company_id, kind, value) values (301, 'email', '${FRONT_DESK}');
    insert into auth.users (id, email) values ('${SALE_USER_ID}', '${SALES}');
    update public.sales set id = ${SALE_ID} where email = '${SALES}';
  `);
}, 120_000);

afterAll(() => database?.close());

beforeEach(() =>
  database.exec(`
    delete from public.crm_activity_events;
    delete from crm_private.gmail_message_copies;
    delete from crm_private.gmail_held_participants;
  `),
);

const storedActivities = async () =>
  (
    await database.query<Record<string, unknown>>(
      "select * from public.crm_activity_events order by occurred_at, id",
    )
  ).rows;

const CONTACT_JANE = { kind: "contact", id: JANE_ID };
const CONTACT_OMAR = { kind: "contact", id: OMAR_ID };
const SALE = { kind: "sale", id: SALE_ID };

const storedParticipants = async () =>
  (
    await database.query(
      `select case when contact_id is null then 'sale' else 'contact' end as kind,
         coalesce(contact_id, sales_id) as id
       from public.crm_activity_participants order by contact_id, sales_id`,
    )
  ).rows;

const withRolledBackRows = async (sql: string, test: () => Promise<void>) => {
  await database.exec(`begin; ${sql}`);
  try {
    await test();
  } finally {
    await database.exec("rollback");
  }
};

const createReviewQueue = () => {
  const held = new Map<string, EmailActivity>();
  const holdForReview = async (activities: readonly EmailActivity[]) =>
    activities.forEach((activity) =>
      held.set(activity.source_event_id, activity),
    );
  return { held, holdForReview };
};

const capture = async (payloads: unknown[], accountEmail = SALES) => {
  const { held, holdForReview } = createReviewQueue();
  const report = await captureGmailPage(
    await pageOf(payloads, accountEmail),
    query,
    holdForReview,
  );
  return { report, held: [...held.values()] };
};

const translateOne = async (fields: Fields, accountEmail = SALES) => {
  const { activities } = await translateGmailPage(
    await pageOf([message(fields)], accountEmail),
    query,
  );
  return activities[0];
};

const INBOUND = message({ id: "18c0000000000001" });
const OUTBOUND = message({
  id: "18c0000000000002",
  from: `"Synthetic Sales" <${SALES}>`,
  to: `"Synthetic, Jane" <${JANE.toUpperCase()}>`,
  at: "2026-01-05T11:30:00.000Z",
  labelIds: ["SENT", "Label_sales"],
  headers: [{ name: "In-Reply-To", value: "<18c1@mail.example.test>" }],
});
const withSubject = (
  email: ReturnType<typeof message>,
  subject: string,
): ReturnType<typeof message> => ({
  ...email,
  payload: {
    ...email.payload,
    headers: email.payload.headers.map((header) =>
      header.name === "Subject" ? { ...header, value: subject } : header,
    ),
  },
});
const UNRELATED = message({ id: "18c0000000000003", from: STRANGER });
const THREAD = [INBOUND, OUTBOUND, INBOUND, UNRELATED];

const EXPECTED_TIMELINE = [
  {
    source: "gmail",
    channel: "email",
    direction: "inbound",
    occurred_at: new Date("2026-01-05T10:00:00.000Z"),
    summary: "Received a sales email",
    source_url: "https://mail.google.com/mail/u/0/#all/18c0000000000001",
    contact_id: JANE_ID,
    company_id: null,
    actor_type: "system",
  },
  {
    source: "gmail",
    channel: "email",
    direction: "outbound",
    occurred_at: new Date("2026-01-05T11:30:00.000Z"),
    summary: "Sent a reply in a sales email thread",
    source_url: "https://mail.google.com/mail/u/0/#all/18c0000000000002",
    contact_id: JANE_ID,
    company_id: null,
    actor_type: "system",
  },
];

describe("captureGmailPage", () => {
  it("keeps one activity per eligible message of a thread, also when it is replayed", async () => {
    const withSubjects = (inbound: string, outbound: string) => [
      withSubject(INBOUND, inbound),
      withSubject(OUTBOUND, outbound),
      withSubject(INBOUND, inbound),
      UNRELATED,
    ];

    const first = await capture(withSubjects("Pricing", "Re: Pricing"));
    const second = await capture(withSubjects("Changed", "Re: Changed"));

    expect(first.report).toEqual({
      logged: 2,
      already_logged: 0,
      held: 0,
      skipped: { duplicate: 1, unrelated: 1, invalid: 0 },
    });
    expect(second.report).toMatchObject({ logged: 0, already_logged: 2 });
    expect(await storedActivities()).toMatchObject([
      { ...EXPECTED_TIMELINE[0], subject: "Pricing" },
      { ...EXPECTED_TIMELINE[1], subject: "Re: Pricing" },
    ]);
  });

  it("keeps one activity when two designated accounts hold the same message", async () => {
    const messageId = "<shared@mail.example.test>";
    const sent = message({
      id: "18c000000000000a",
      from: SALES,
      to: JANE,
      cc: FOUNDER,
      labelIds: ["SENT"],
      subject: "Pricing",
      messageId,
    });
    const received = message({
      id: "18d000000000000b",
      from: SALES,
      to: JANE,
      cc: FOUNDER,
      at: "2026-01-05T10:00:07.000Z",
      subject: "[External] Pricing",
      messageId,
    });

    await capture([sent]);
    const { report } = await capture([received], FOUNDER);

    expect(report).toMatchObject({ logged: 0, already_logged: 1 });
    expect(await storedActivities()).toMatchObject([
      { direction: "outbound", contact_id: JANE_ID, subject: "Pricing" },
    ]);
  });

  it("keeps every participant of an activity, once each", async () => {
    await capture([message({ cc: OMAR })]);
    await capture([message({ cc: OMAR })]);

    expect(await storedActivities()).toMatchObject([{ contact_id: JANE_ID }]);
    expect(await storedParticipants()).toEqual([
      CONTACT_JANE,
      CONTACT_OMAR,
      SALE,
    ]);
  });

  it("adds a participant that only another account's copy names", async () => {
    const fields = { from: FOUNDER, to: JANE };
    await capture(
      [message({ ...fields, id: "18d1", messageId: "<bcc@x.test>" })],
      FOUNDER,
    );
    await capture([
      message({ ...fields, id: "18c1", messageId: "<bcc@x.test>" }),
    ]);

    expect(await storedActivities()).toHaveLength(1);
    expect(await storedParticipants()).toEqual([CONTACT_JANE, SALE]);
  });

  it.each([
    ["another participant", OMAR_ID],
    ["a contact who was not on the message", 103],
  ])(
    "moves a contact's participation when a member merges it into %s",
    async (_case, winnerId) => {
      await capture([message({ cc: OMAR })]);

      await withRolledBackRows(
        `insert into public.contacts (id, first_name, last_name) values (103, 'Jan', 'Synthetic');
       select set_config('request.jwt.claims', '{"sub": "${SALE_USER_ID}", "role": "authenticated"}', true);
       set local role authenticated;
       select public.merge_contacts(${JANE_ID}, ${winnerId});`,
        async () => {
          expect(await storedActivities()).toMatchObject([
            { contact_id: winnerId },
          ]);
          expect(await storedParticipants()).toEqual(
            winnerId === OMAR_ID
              ? [CONTACT_OMAR, SALE]
              : [CONTACT_OMAR, { kind: "contact", id: winnerId }, SALE],
          );
        },
      );
    },
  );

  describe("when a copy shows recipients that another copy lacks", () => {
    const fields = {
      from: SALES,
      to: JANE,
      messageId: "<bcc@mail.example.test>",
    };
    const sentCopy = message({
      ...fields,
      id: "18c000000000000a",
      labelIds: ["SENT"],
      headers: [{ name: "Bcc", value: `${OMAR}, ${FOUNDER}` }],
    });
    const inboxCopy = message({
      ...fields,
      id: "18d000000000000b",
      at: "2026-01-05T10:00:07.000Z",
    });
    const sent = { payloads: [sentCopy], account: SALES };
    const inbox = { payloads: [inboxCopy], account: FOUNDER };

    it.each([
      ["sent copy first", [sent, inbox]],
      ["inbox copy first", [inbox, sent]],
      [
        "both copies on one page",
        [{ payloads: [inboxCopy, sentCopy], account: SALES }],
      ],
    ])("holds one unassigned item: %s", async (_case, pages) => {
      const { held, holdForReview } = createReviewQueue();

      for (const { payloads, account } of [...pages, ...pages]) {
        await captureGmailPage(
          await pageOf(payloads, account),
          query,
          holdForReview,
        );
      }

      expect(await storedActivities()).toEqual([]);
      expect([...held.values()]).toMatchObject([
        {
          contact_id: null,
          participant_ids: expect.arrayContaining([CONTACT_JANE, CONTACT_OMAR]),
        },
      ]);
    });

    describe("and the first of them is held without a contact", () => {
      const sharedFields = { ...fields, to: FRONT_DESK };
      const sentCopyWithContacts = message({
        ...sharedFields,
        id: "18c000000000000a",
        labelIds: ["SENT"],
        headers: [{ name: "Bcc", value: [JANE, OMAR, FOUNDER].join(", ") }],
      });
      const sharedInboxCopy = message({
        ...sharedFields,
        id: "18d000000000000b",
      });
      const sent = { payloads: [sentCopyWithContacts], account: SALES };
      const inbox = { payloads: [sharedInboxCopy], account: FOUNDER };

      it.each([
        ["sent copy first", [sent, inbox]],
        ["inbox copy first", [inbox, sent]],
        [
          "both copies on one page",
          [
            {
              payloads: [sharedInboxCopy, sentCopyWithContacts],
              account: SALES,
            },
          ],
        ],
      ])(
        "holds one unassigned item with every participant: %s",
        async (_case, pages) => {
          const { held, holdForReview } = createReviewQueue();

          for (const { payloads, account } of [...pages, ...pages]) {
            const report = await captureGmailPage(
              await pageOf(payloads, account),
              query,
              holdForReview,
            );
            expect(report).toMatchObject({ logged: 0, held: 1 });
          }

          expect(await storedActivities()).toEqual([]);
          expect([...held.values()]).toMatchObject([{ contact_id: null }]);
          const [{ participant_ids }] = held.values();
          expect(new Set(participant_ids)).toEqual(
            new Set([CONTACT_JANE, CONTACT_OMAR, SALE]),
          );
        },
      );

      it("adds the later participants to the activity that a reviewer logged", async () => {
        const { held } = await capture([sharedInboxCopy], FOUNDER);
        await reviewAs(OMAR_ID, held[0]);
        expect(await storedParticipants()).toEqual([SALE]);

        const later = await capture([sentCopyWithContacts]);
        await capture([sentCopyWithContacts]);

        expect(later.report).toMatchObject({ already_logged: 1, held: 0 });
        expect(later.held).toEqual([]);
        expect(await storedActivities()).toMatchObject([
          { contact_id: OMAR_ID },
        ]);
        expect(await storedParticipants()).toEqual([
          CONTACT_JANE,
          CONTACT_OMAR,
          SALE,
        ]);
      });

      it.each([
        [
          "moves a held participant when a member merges it into a new contact",
          103,
          [CONTACT_OMAR, { kind: "contact", id: 103 }, SALE],
        ],
        [
          "keeps a held participant once when a member merges it into another",
          OMAR_ID,
          [CONTACT_OMAR, SALE],
        ],
      ])("%s", async (_case, winnerId, participants) => {
        const { held } = await capture([sentCopyWithContacts]);

        await withRolledBackRows(
          `insert into public.contacts (id, first_name, last_name) values (103, 'Jan', 'Synthetic');
           select set_config('request.jwt.claims', '{"sub": "${SALE_USER_ID}", "role": "authenticated"}', true);
           set local role authenticated;
           select public.merge_contacts(${JANE_ID}, ${winnerId});
           reset role;`,
          async () => {
            const later = await capture([sharedInboxCopy], FOUNDER);
            await reviewAs(OMAR_ID, held[0]);

            expect(later.held).toMatchObject([
              { participant_ids: participants },
            ]);
            expect(await storedParticipants()).toEqual(participants);
          },
        );
      });

      it("drops a held participant whose contact is deleted", async () => {
        const { held } = await capture([sentCopyWithContacts]);

        await withRolledBackRows(
          `delete from public.contacts where id = ${JANE_ID};`,
          async () => {
            await reviewAs(OMAR_ID, held[0]);

            expect(await storedParticipants()).toEqual([CONTACT_OMAR, SALE]);
          },
        );
      });
    });

    const reviewAs = (contactId: number, held: EmailActivity) => {
      const {
        participant_ids: _participants,
        subject: _subject,
        ...event
      } = held;
      return query("select public.log_crm_activity($1::text::jsonb)", [
        JSON.stringify({
          ...event,
          source: "gmail",
          channel: "email",
          contact_id: contactId,
        }),
      ]);
    };

    it("keeps the activity that a reviewer logs for the held message", async () => {
      const { held } = await capture([sentCopy]);
      await reviewAs(OMAR_ID, held[0]);
      const participantsWhenLogged = await storedParticipants();

      const { report } = await capture([inboxCopy], FOUNDER);

      expect(report).toMatchObject({ already_logged: 1, held: 0 });
      expect(await storedActivities()).toMatchObject([{ contact_id: OMAR_ID }]);
      expect(participantsWhenLogged).toEqual([
        CONTACT_JANE,
        CONTACT_OMAR,
        SALE,
      ]);
      expect(await storedParticipants()).toEqual(participantsWhenLogged);
    });

    describe("and a later sync resolves it to another contact", () => {
      const shareJane = `insert into public.contact_channels (company_id, kind, value) values (301, 'email', '${JANE}');`;
      const unshareJane = `delete from public.contact_channels where value = '${JANE}';`;

      it.each([
        ["inbox copy first", inbox, "", JANE_ID, shareJane, sent],
        ["sent copy first", sent, shareJane, OMAR_ID, unshareJane, inbox],
      ])(
        "moves the message from the timeline to one unassigned item: %s",
        (_case, first, setup, firstContactId, change, second) =>
          withRolledBackRows(setup, async () => {
            const { held, holdForReview } = createReviewQueue();
            const sync = async ({ payloads, account }: typeof sent) =>
              captureGmailPage(
                await pageOf(payloads, account),
                query,
                holdForReview,
              );
            await sync(first);
            await database.exec(change);
            const replay = await sync(first);

            expect(replay).toMatchObject({ already_logged: 1, held: 0 });
            expect(await storedActivities()).toMatchObject([
              { contact_id: firstContactId },
            ]);

            const conflict = await sync(second);
            const replays = [await sync(first), await sync(second)];

            for (const report of [conflict, ...replays]) {
              expect(report).toMatchObject({
                logged: 0,
                already_logged: 0,
                held: 1,
              });
            }
            expect(await storedActivities()).toEqual([]);
            expect(await storedParticipants()).toEqual([]);
            expect([...held.values()]).toMatchObject([{ contact_id: null }]);
            const [{ participant_ids }] = held.values();
            expect(participant_ids).toHaveLength(3);
            expect(participant_ids).toEqual(
              expect.arrayContaining([CONTACT_JANE, CONTACT_OMAR, SALE]),
            );
          }),
      );

      it("keeps the activity that a reviewer logs after the conflict", async () => {
        await capture([inboxCopy], FOUNDER);

        await withRolledBackRows(shareJane, async () => {
          const { held } = await capture([sentCopy]);
          await reviewAs(JANE_ID, held[0]);

          await capture([inboxCopy], FOUNDER);
          const { report } = await capture([sentCopy]);

          expect(report).toMatchObject({ already_logged: 1, held: 0 });
          expect(await storedActivities()).toMatchObject([
            { contact_id: JANE_ID },
          ]);
          expect(await storedParticipants()).toEqual([
            CONTACT_JANE,
            CONTACT_OMAR,
            SALE,
          ]);
        });
      });

      it("keeps the activity when that contact is the winner of a merge", async () => {
        await capture([inboxCopy], FOUNDER);

        await withRolledBackRows(
          `select public.merge_contacts(${JANE_ID}, ${OMAR_ID});`,
          async () => {
            const { report } = await capture([sentCopy]);

            expect(report).toMatchObject({ already_logged: 1, held: 0 });
            expect(await storedActivities()).toMatchObject([
              { contact_id: OMAR_ID },
            ]);
          },
        );
      });
    });
  });

  it("logs a message whose first copy on the page names no contact", async () => {
    const fields = { from: SALES, to: STRANGER, messageId: "<x@y.test>" };

    const { report } = await capture([
      message({ ...fields, id: "18c1" }),
      message({
        ...fields,
        id: "18c2",
        labelIds: ["SENT"],
        headers: [{ name: "Bcc", value: JANE }],
      }),
    ]);

    expect(report).toMatchObject({ logged: 1, skipped: { duplicate: 1 } });
    expect(await storedActivities()).toMatchObject([{ contact_id: JANE_ID }]);
  });

  describe("beside a fixture run", () => {
    const addFixtureContact = (address: string) => `
      insert into public.fixture_runs (run_id) values ('${FIXTURE_RUN}');
      insert into public.contacts (id, first_name, last_name, email_jsonb, fixture_run_id)
      values (${FIXTURE_CONTACT_ID}, 'Fixture', 'Synthetic', '[{"email": "${address}", "type": "Work"}]', '${FIXTURE_RUN}');
    `;

    it("does not match a fixture contact", () =>
      withRolledBackRows(addFixtureContact(STRANGER), async () => {
        const { report } = await capture([UNRELATED]);

        expect(report).toMatchObject({ logged: 0, skipped: { unrelated: 1 } });
        expect(await storedActivities()).toEqual([]);
      }));

    it("still matches a contact whose address a fixture contact shares", () =>
      withRolledBackRows(addFixtureContact(JANE), async () => {
        await capture([INBOUND]);

        expect(await storedActivities()).toMatchObject([
          { contact_id: JANE_ID, fixture_run_id: null },
        ]);
      }));

    it("does not take a fixture run's activity for its own", async () => {
      const { source_event_id } = await translateOne({
        id: "18c0000000000001",
      });

      await withRolledBackRows(addFixtureContact(STRANGER), async () => {
        await query("select public.log_crm_activity($1::text::jsonb)", [
          JSON.stringify({
            source: "gmail",
            source_event_id,
            channel: "email",
            direction: "inbound",
            occurred_at: "2026-01-05T10:00:00.000Z",
            summary: "Received a sales email",
            contact_id: FIXTURE_CONTACT_ID,
          }),
        ]);

        const { report } = await capture([INBOUND]);

        expect(report).toMatchObject({ logged: 1, already_logged: 0 });
        expect(await storedActivities()).toMatchObject([
          { contact_id: FIXTURE_CONTACT_ID, fixture_run_id: FIXTURE_RUN },
          { contact_id: JANE_ID, fixture_run_id: null },
        ]);
      });
    });

    it("refuses a fixture contact as a participant", async () => {
      await capture([INBOUND]);

      await withRolledBackRows(addFixtureContact(STRANGER), () =>
        expect(
          query(
            `insert into public.crm_activity_participants (event_id, contact_id)
             select id, $1 from public.crm_activity_events`,
            [FIXTURE_CONTACT_ID],
          ),
        ).rejects.toMatchObject({ code: "42501" }),
      );
    });

    it("does not name a fixture run's sales member", () =>
      withRolledBackRows(
        `insert into public.fixture_runs (run_id) values ('${FIXTURE_RUN}');
         update public.sales set fixture_run_id = '${FIXTURE_RUN}' where id = ${SALE_ID};`,
        async () => {
          await capture([INBOUND]);

          expect(await storedParticipants()).toEqual([CONTACT_JANE]);
        },
      ));
  });

  it("holds a message from a shared address without naming a person", async () => {
    const { report, held } = await capture([message({ from: FRONT_DESK })]);

    expect(report).toMatchObject({ logged: 0, held: 1 });
    expect(held).toEqual([
      {
        source_event_id: expect.stringMatching(/^[0-9a-f]{64}$/),
        subject: null,
        direction: "inbound",
        occurred_at: "2026-01-05T10:00:00.000Z",
        summary: "Received a sales email",
        source_url: "https://mail.google.com/mail/u/0/#all/18c0000000000001",
        contact_id: null,
        participant_ids: [{ kind: "sale", id: SALE_ID }],
      },
    ]);
    expect(await storedActivities()).toEqual([]);
  });

  it("does not hold a message for review once it is on the timeline", async () => {
    await capture([INBOUND]);
    await database.exec(
      `insert into public.contact_channels (company_id, kind, value) values (301, 'email', '${JANE}')`,
    );

    const { report, held } = await capture([INBOUND]);
    await database.exec(
      `delete from public.contact_channels where value = '${JANE}'`,
    );

    expect(report).toMatchObject({ already_logged: 1, held: 0 });
    expect(held).toEqual([]);
  });

  it("stores, holds and reports no content, address or raw identifier", async () => {
    const { report, held } = await capture([
      ...THREAD,
      message({ id: "18c0000000000004", from: FRONT_DESK, cc: STRANGER }),
      message({ id: `${MARKER} not a Gmail id` }),
      { snippet: MARKER },
    ]);

    const rows = await storedActivities();
    expect(rows).toHaveLength(2);
    expect(held).toHaveLength(1);
    expect(report.skipped).toEqual({ duplicate: 1, unrelated: 1, invalid: 2 });
    const { rows: copies } = await database.query(
      "select * from crm_private.gmail_message_copies",
    );
    expect(copies).toHaveLength(3);
    expect(JSON.stringify([rows, copies, held, report])).not.toMatch(
      /SYNTH-SENSITIVE|MRN|patient|claim|\.pdf|example\.test|@/i,
    );
  });

  it.each(["database", "review queue"])(
    "hides the text of a %s failure",
    async (failing) => {
      const fail = async () => {
        throw new Error(`${MARKER} ${JANE}`);
      };
      const isDatabase = failing === "database";
      const page = await pageOf([message({ from: FRONT_DESK })]);

      const error = await captureGmailPage(
        page,
        isDatabase ? fail : query,
        isDatabase ? async () => {} : fail,
      ).catch((thrown: unknown) => thrown);

      expect(error).toEqual(new Error("Gmail capture failed"));
      expect((error as Error).cause).toBeUndefined();
    },
  );

  it("refuses a calendar page", async () => {
    const page = await pageOf([INBOUND]);

    await expect(
      captureGmailPage(
        { ...page, stream: { ...page.stream, source: "calendar" } },
        query,
        async () => {},
      ),
    ).rejects.toThrow("Gmail capture failed");

    expect(await storedActivities()).toEqual([]);
  });

  it("refuses the mailbox of an account that is not designated", async () => {
    await expect(
      capture([message({ to: STRANGER })], STRANGER),
    ).rejects.toThrow("Gmail capture failed");

    expect(await storedActivities()).toEqual([]);
  });

  it("runs as the sync sink and adds nothing when the mailbox is read again", async () => {
    const { held, holdForReview } = createReviewQueue();
    const mailbox = [...THREAD, message({ id: "18c5", from: FRONT_DESK })];
    const sync = () =>
      runGoogleSync(
        {
          accounts: [SALES],
          selection: {
            gmail: { labelIds: ["Label_sales"] },
            calendar: { calendarId: "sales-calendar" },
          },
          leaseSeconds: 300,
          maxPagesPerRun: 5,
        },
        {
          config: {
            designatedAccounts: DESIGNATED,
            allowedRedirectUris: [],
            clientId: "synthetic-client",
            authorizationEndpoint: "https://accounts.example.test/auth",
          },
          reader: {
            readPage: async ({ stream }) => ({
              ok: true,
              items:
                stream.source === "gmail"
                  ? mailbox.map((payload) => ({
                      providerItemId: payload.id,
                      payload,
                    }))
                  : [],
              nextPageToken: null,
              checkpoint: "synthetic-history",
            }),
          },
          access: { connectionStatus: async () => "connected" },
          sink: {
            processPage: async (stream, events, sinkQuery) => {
              if (stream.source !== "gmail") return;
              await captureGmailPage(
                { stream, events, designatedAccounts: DESIGNATED },
                sinkQuery,
                holdForReview,
              );
            },
          },
          cursors: createSqlSyncCursorStore(query, (run) =>
            database.transaction((transaction) =>
              run((text, params) => transaction.query(text, params)),
            ),
          ),
        },
      );

    const [first] = await sync();
    const [second] = await sync();

    expect([first.outcome, second.outcome]).toEqual(["completed", "completed"]);
    expect(await storedActivities()).toMatchObject(EXPECTED_TIMELINE);
    expect(held.size).toBe(1);
  });
});

const UNLABELLED_DETAILS = [
  "Patient full name: Synthetic Person",
  "Patient Synthetic Person",
  "Synthetic Person, your patient",
  "Patients Synthetic and Person",
  "Pt Synthetic Person",
  "Room 12 Pt Synthetic Person",
  "01/02/2027 Pt Synthetic Person",
  "Visit at 3pm Pt Synthetic Person",
  "Visit at 15:30 (Pt Synthetic Person)",
  "Inpatient name: Synthetic Person",
  "Outpatient name: Synthetic Person",
  "Outpatient full name: Synthetic Person",
  "InpatientName: Synthetic Person",
  "Inpatient: Synthetic Person",
  "Outpatient Synthetic Person",
  "Outpatient surgery Synthetic Person",
  "Synthetic Person, inpatient",
  "Outpatient billing, name: Synthetic Person",
  "Outpt name: Synthetic Person",
  "PtName: Synthetic Person",
  "3pm Pt on file, full name: Synthetic Person",
  "3pm Pt on file: Synthetic Person",
  "Visit 3:30 p.m. Pt today Synthetic Person",
  "Full name: Synthetic Person",
  "Full name: Synthetic Person, demo 3pm PT",
  "Inpatient services rendered to Synthetic Person",
  "Inpatient and outpatient billing for Synthetic Person",
  "Outpatient billing for Synthetic Person",
  "Outpatient billing Synthetic Person",
  "3pmPt on file: Synthetic Person",
  "3pm P.T. on file: Synthetic Person",
  "3pmpt on file Synthetic Person",
  "3 p.m.P.T. on file Synthetic Person",
  "3pm P. T. Synthetic Person",
  "Room 12 P/T Synthetic Person",
  "NewPt Synthetic Person",
  "NewP.T. Synthetic Person",
  "PtSynthetic Person",
  "PTSynthetic Person",
  "3pm NEWPT on file: Synthetic Person",
  "3pm newpt on file: Synthetic Person",
  "Synthetic Person, NEWPT",
  "Synthetic Person is ourpt",
  "ESTPTS Synthetic and Person",
  "newp.t. Synthetic Person",
  "NEWP/T Synthetic Person",
  "newptname Synthetic Person",
  "3pmNEWPT Synthetic Person",
  "NEWPTSYNTHETIC Person",
  "PTSYNTHETIC Person",
  "ptsynthetic Person",
  "outptsynthetic Person",
  "3pmPTSYNTHETIC Person",
  "3pm OURPTSynthetic Person",
  "3pm ourptSynthetic Person",
  "3pm OURPTSYNTHETIC Person",
  "3pm ourptsynthetic Person",
  "3pm OurPtSynthetic Person",
  "Synthetic Person is our 3pm Pt",
  "Synthetic Person, demo 3pm PT",
  "Re: Synthetic Person's outpatient billing",
  "Synthetic Person inpatient and outpatient services",
  "The claim number is 998877",
  "Claims 998877 and 998878",
  "998877 is the disputed claim",
  "Appeal for 99-88-77",
  "CLM 998877",
  "eClaim number 998877",
  "998877 is the eClaim",
  "e-Claim 99-88-77",
  "eCLM 998877",
  "3pmClaim 99-88-77",
  "eAppeal 99-88-77",
  "eEOB 99-88-77",
  "myEOB 99-88-77",
  "E.O.B. 99-88-77",
  "eIDR 99-88-77",
  "I.D.R. 99-88-77",
];

// Only the capture screen refuses these, not crm_private.is_email_subject.
const UNLISTED_LABELS = [
  "3pm ESTPTSynthetic Person",
  "3pm estptsynthetic",
  "3pm CURRENTPTSYNTHETIC",
  "ESTPT_Synthetic",
  "Biopsy results for Synthetic Person",
  "Biopsy results for Synthetic",
  "Synthetic's MRI",
  "Re: Synthetic Person",
  "SYNTHETIC PERSON",
  "Follow-up: Person, Synthetic",
  "Surgery for S. Person",
  "Billing call about Synthetic-Person",
  "Pricing call. Synthetic had knee pain",
  "Claim for Synthetic",
  "Demo for \u674e\u5c0f\u9f99",
  "Follow-up: Quick, Synthetic",
  "Quick's MRI",
  "Quick\u2019s MRI",
  "Follow-up: Sales, Synthetic",
  "Deck's MRI",
  "Call's review",
  "Follow-up with Quick",
  "MRI pricing for Sales",
  "Call with Synthetic",
  "Synthetic",
  "Synthetic pricing for 2027",
  "Synthetic's onboarding plan and next steps",
  "Radiology group proposal for Synthetic",
  "Follow-up: Deck, April 12/31/1990",
  "Follow-up: Sales, June 09:30",
  "Sales June 09:30",
  "Sales June 0930",
  "Deck April 12-31-1990",
  "Deck April 12\u201331\u20131990",
  "Deck April 12.31.1990",
  "Deck April 12 / 31 / 1990",
  "Deck April 1990-12-31",
  "Follow-up: Deck, April 12",
  "Follow-up: Deck, April 1990",
  "Follow-up: Deck,June 12 at 3pm",
  "Follow-up: Deck, (May 12)",
  "Follow-up: Deck\uff0c May 12",
  "Outpatient billing, April 12",
  "Demo June 32",
  "Demo June 0",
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
  "Claim reviews \u2468\u2467\u2466",
  "Follow-up: Deck\ufe10 April 12",
  "Follow-up: Deck\u201a April 12",
  "Follow-up: Deck\u2019 April 12",
  "Demo June 1, 24:30",
  "Demo June 1, 13pm",
  "Demo June 1, 0pm",
  "Demo June 1, 15:30pm",
  "Demo June 2027 37pm",
  "Sales Synthetic Person",
  "Sales Ⓢⓨⓝⓣⓗⓔⓣⓘⓒ Ⓟⓔⓡⓢⓞⓝ",
  "ⓟⓣ 12 demo",
  "Pricing callⓈ",
  "Sales ⅭⅠⅤⅠⅭ",
  "Sales ㋿ ㈱",
  "Sales ⼩⿓",
  "Sales ⺅⺡",
  "Sales ₳₦₦₳",
  "Sales ⠚⠁⠝⠑",
  "Sales \u25cc\u036b\u0363\u0364",
  "Sales 🆂🅰🅼",
  "Sales ２０２７",
  "Sales ②⓪②⑦",
  "Demo 🎉",
  "Demo 🎉 next week → pricing",
  "Demo 👩🏽‍💻 ✔️ 1️⃣ • Q1 … “pricing” – €500",
  "NeoSoft® onboarding",
  "Sales 𝟚𝟘𝟚𝟟",
  "Sales ２",
  "Sales q²",
  "Sales \u212a",
  "Ｄｅｍｏ at 3pm PT",
  "Demo\u200b at 3pm PT",
  "Pric\u0456ng call",
  "Pricing\u0301 call",
  "Pricing caf\u00e9",
];

const SALES_SUBJECTS = [
  "Pricing for claim reviews",
  "Outpatient billing in 2027",
  "Re: Inpatient and outpatient billing",
  "Outpatient billing call at 3:30pm",
  "Demo at 3pm PT",
  "Demo Tuesday 3:30 p.m. (PT)",
  "Demo 15:30 PT on Tuesday",
  "3pm PT demo",
  "Call 3pm PT / 6pm ET",
  "Outpatient billing demo on 01/12/2027 at 3 p.m. PT",
  "Fwd: RE: Demo at 3pm P.T.",
  "Intro call with your outpatient billing team",
  "eClaim reviews",
  "Attempt 2: receipt for the ChatGPT script",
  "ATTEMPT 2: RECEIPT FOR THE CHATGPT SCRIPT",
  "CPT codes and prompt payment",
  "Concept deck for your billing dept",
  "PTO policy and PTAN setup",
  "Our PTO policy",
  "Description of our options",
  "Pricing review on 12 Sept",
  "Demo on June 1",
  "Demo June 31 at 3pm PT",
  "Pricing review on April 12, 2027",
  "Demo June 1, 3pm PT",
  "Demo June 1 15:30 PT",
  "Demo June 1, 12:30pm PT",
  "Demo June 1 23:59 PT",
  "Demo June 1, 09:30 am",
  "Demo \u2013 June 1",
  "Outpatient billing for May 2027.",
  "NeoBank pricing for 2027",
  "NeoBank's onboarding plan and next steps",
  "Radiology group proposal",
  "NeoBank\u2019s onboarding plan \u2014 next steps",
  "Demo & pricing: 50% discount, $500/month [Q1] #2 @ 3pm",
];

describe("email subject", () => {
  it("stores the Subject header of a captured email and none of its body", async () => {
    const { report } = await capture([message({ subject: "Pricing call" })]);

    const rows = await storedActivities();
    expect(report.logged).toBe(1);
    expect(rows).toMatchObject([
      { subject: "Pricing call", summary: "Received a sales email" },
    ]);
    expect(JSON.stringify(rows)).not.toMatch(/SYNTH-SENSITIVE|MRN|patient/i);
  });

  it.each<[string, string, string | null]>([
    ["a patient name", "Patient name: Synthetic Person", null],
    ["a claim number", "Claim #998877", null],
    ...UNLABELLED_DETAILS.map((subject): [string, string, null] => [
      `"${subject}"`,
      subject,
      null,
    ]),
    ...UNLISTED_LABELS.map((subject): [string, string, null] => [
      `"${subject}"`,
      subject,
      null,
    ]),
    ["a claim number past the cut", `Claim ${"a".repeat(210)} 998877`, null],
    ...SALES_SUBJECTS.map((subject): [string, string, string] => [
      `"${subject}"`,
      subject,
      subject,
    ]),
    [
      "a patient name past the cut",
      `${"a".repeat(210)} Patient name: Synthetic Person`,
      null,
    ],
    ["an injected header line", "Hello\r\nFrom: Synthetic Person", null],
    ["a control character", "Synthetic\u0000Person", null],
    ["half of a character pair", "Synthetic Person \ud83d", null],
    ["a folded line", "Quarterly\r\n review", "Quarterly review"],
    ["a line separator", "Quarterly\u2028review", "Quarterly review"],
    ["a no-break space", "Quarterly\u00a0review", "Quarterly review"],
    ["full-width punctuation", "Demo\uff1a pricing", "Demo: pricing"],
    ["more than 200 characters", "a".repeat(250), "a".repeat(200)],
    ["an emoji past the cut", `${"a".repeat(210)} 🎉`, null],
  ])(
    "logs the email when its subject has %s",
    async (_case, subject, stored) => {
      const logs = (["debug", "error", "info", "log", "warn"] as const).map(
        (method) => vi.spyOn(console, method).mockImplementation(() => {}),
      );

      const { report } = await capture([message({ subject })]);

      const logged = logs.flatMap((log) => log.mock.calls);
      vi.restoreAllMocks();
      const rows = await storedActivities();
      expect(report.logged).toBe(1);
      expect(rows).toHaveLength(1);
      expect(rows[0].subject).toBe(stored);
      expect(JSON.stringify([rows, report])).not.toMatch(
        /Synthetic|Person|998877/,
      );
      expect(logged).toEqual([]);
    },
  );

  it("screens a long subject of safe words without delay", async () => {
    const subject = `3pm PT ${"1/2 3 p.m. ".repeat(2_000)}Synthetic Person`;

    const { report } = await capture([message({ subject })]);

    expect(report.logged).toBe(1);
    expect(await storedActivities()).toMatchObject([{ subject: null }]);
  });

  it("fills the subject of an event captured before subjects were stored", async () => {
    const email = message({ subject: "Pricing call" });
    await capture([email]);
    await database.exec("update public.crm_activity_events set subject = null");
    const [before] = await storedActivities();

    const { report } = await capture([email]);

    expect(report).toMatchObject({ logged: 0, already_logged: 1 });
    expect(before.subject).toBeNull();
    expect(await storedActivities()).toEqual([
      { ...before, subject: "Pricing call" },
    ]);
  });

  it("leaves out a subject that only the database refuses", async () => {
    await capture([message()]);
    const [{ source_event_id }] = await storedActivities();

    await fillSubjects(
      [
        {
          source_event_id: String(source_event_id),
          subject: "Patient name: Synthetic Person",
        },
      ],
      query,
    );

    expect(await storedActivities()).toMatchObject([{ subject: null }]);
  });

  it.each([
    ["a line feed", "email", "Pricing\ncall"],
    ["a carriage return", "email", "Pricing\rcall"],
    ["a next-line character", "email", "Pricing\u0085call"],
    ["a paragraph separator", "email", "Pricing\u2029call"],
    ["201 characters", "email", "a".repeat(201)],
    ["a patient name", "email", "Patient name: x"],
    ...UNLABELLED_DETAILS.map((subject): [string, string, string] => [
      `"${subject}"`,
      "email",
      subject,
    ]),
    ["no visible text", "email", " "],
    ["a channel other than email", "note", "Pricing call"],
  ])("refuses a stored subject with %s", async (_case, channel, subject) => {
    await capture([message()]);

    await expect(
      database.query(
        "update public.crm_activity_events set channel = $1, subject = $2",
        [channel, subject],
      ),
    ).rejects.toMatchObject({
      code: "23514",
      constraint: "crm_activity_events_email_subject_check",
    });
  });
});

describe("translateGmailPage", () => {
  it.each([
    "3pm OurPtSynthetic Person",
    ...UNLISTED_LABELS,
    ..."in out new old our my your his her their the am pm"
      .split(" ")
      .flatMap((label) => [
        `3pm ${label}ptsynthetic Person`,
        `3pm ${label.toUpperCase()}PTSYNTHETIC Person`,
        `3pm ${label}ptSynthetic Person`,
        `3pm ${label.toUpperCase()}PTSynthetic Person`,
      ]),
  ])("leaves out %j before it reaches the database", async (subject) => {
    const { activities } = await translateGmailPage(
      await pageOf([message({ subject })]),
      query,
    );

    expect(activities).toMatchObject([{ subject: null }]);
  });

  it.each([
    ["parenthesized", 0x249c],
    ["circled capital", 0x24b6],
    ["circled small", 0x24d0],
    ["parenthesized capital", 0x1f110],
    ["squared", 0x1f130],
    ["negative circled", 0x1f150],
    ["negative squared", 0x1f170],
    ["flag", 0x1f1e6],
    ["fullwidth", 0xff41],
    ["bold", 0x1d41a],
    ["invisible tag", 0xe0061],
  ])("leaves out a name in %s letters", async (_case, firstLetter) => {
    const name = Array.from("syntheticperson", (letter) =>
      String.fromCodePoint(
        firstLetter + letter.charCodeAt(0) - "a".charCodeAt(0),
      ),
    );
    const subjects = [`Sales ${name.join("")}`, `Sales ${name.join(" ")}`];

    const { activities } = await translateGmailPage(
      await pageOf(
        subjects.map((subject, index) =>
          message({ id: (index + 1).toString(16), subject }),
        ),
      ),
      query,
    );

    expect(activities).toMatchObject([{ subject: null }, { subject: null }]);
  });

  it("leaves out a month that may be a given name", async () => {
    const months =
      "January February March April May June July August September October November December".split(
        " ",
      );
    const subjects = months.flatMap((month) => [
      `Follow-up: Deck, ${month} 12/31/1990`,
      `Follow-up: Sales, ${month} 09:30`,
      `Follow-up: Sales, ${month} 12`,
      `Sales ${month} 09:30`,
    ]);

    const { activities } = await translateGmailPage(
      await pageOf(
        subjects.map((subject, index) =>
          message({ id: (index + 1).toString(16), subject }),
        ),
      ),
      query,
    );

    expect(activities).toHaveLength(subjects.length);
    expect(activities.filter(({ subject }) => subject !== null)).toEqual([]);
  });

  it("leaves out a name that is also a listed sales word", async () => {
    const subjects = (SALES_WORD.match(/[a-z]{2,}/g) ?? []).flatMap((word) => [
      `Follow-up: ${word}, Synthetic`,
      `${word}'s MRI`,
      `${word}'s review`,
      `MRI for ${word}`,
    ]);

    const { activities } = await translateGmailPage(
      await pageOf(
        subjects.map((subject, index) =>
          message({ id: (index + 1).toString(16), subject }),
        ),
      ),
      query,
    );

    expect(activities).toHaveLength(subjects.length);
    expect(activities.filter(({ subject }) => subject !== null)).toEqual([]);
  });

  it("returns records that satisfy the sales summary contract", async () => {
    const { activities } = await translateGmailPage(
      await pageOf(THREAD),
      query,
    );

    expect(activities).toHaveLength(2);
    for (const activity of activities) {
      const { direction, occurred_at, participant_ids, source_url, summary } =
        activity;
      const record = {
        direction,
        occurred_at,
        participant_ids,
        source_url,
        summary,
      };
      expect(validateSalesSummary(record)).toEqual({
        status: "accepted",
        record,
      });
      expect(participant_ids).toEqual([
        { kind: "contact", id: JANE_ID },
        { kind: "sale", id: SALE_ID },
      ]);
    }
  });

  it.each<[string, Fields, number | null, number[]]>([
    [
      "sender with a colleague in Cc",
      { cc: OMAR },
      JANE_ID,
      [JANE_ID, OMAR_ID],
    ],
    [
      "unknown sender with a contact in Cc",
      { from: STRANGER, cc: JANE },
      null,
      [JANE_ID],
    ],
    [
      "outbound mail to two contacts",
      { from: SALES, to: `${JANE}, ${OMAR}` },
      null,
      [JANE_ID, OMAR_ID],
    ],
    [
      "outbound mail to a contact and an unknown address",
      { from: SALES, to: `${JANE}, ${STRANGER}` },
      JANE_ID,
      [JANE_ID],
    ],
    [
      "outbound mail to a contact and a shared address",
      { from: SALES, to: JANE, cc: FRONT_DESK },
      JANE_ID,
      [JANE_ID],
    ],
    [
      "outbound mail to a shared address",
      { from: SALES, to: FRONT_DESK },
      null,
      [],
    ],
    [
      "outbound mail to an address group",
      { from: SALES, to: `Clinic: ${JANE}, ${OMAR};` },
      null,
      [JANE_ID, OMAR_ID],
    ],
    [
      "a sender whose display name is a contact's address",
      { from: `"${JANE}" <${FRONT_DESK}>` },
      null,
      [],
    ],
  ])("links %s", async (_case, fields, contactId, contactIds) => {
    const activity = await translateOne(fields);

    expect(activity.contact_id).toBe(contactId);
    expect(
      activity.participant_ids
        .filter(({ kind }) => kind === "contact")
        .map(({ id }) => id),
    ).toEqual(contactIds);
  });

  it("treats mail sent through an alias as outbound", async () => {
    const activity = await translateOne({
      from: "alias@example.test",
      to: JANE,
      labelIds: ["SENT", "INBOX"],
    });

    expect(activity).toMatchObject({
      direction: "outbound",
      contact_id: JANE_ID,
    });
  });

  it("resolves a sales member's registered alias on a colleague's copy", () =>
    withRolledBackRows(
      `update public.sales set secondary_emails = '["Alias@Example.test"]' where id = ${SALE_ID};`,
      async () => {
        const fields = { to: JANE, cc: FOUNDER };

        const fromAlias = await translateOne(
          { ...fields, from: "alias@example.test" },
          FOUNDER,
        );

        expect(fromAlias).toMatchObject({
          direction: "outbound",
          contact_id: JANE_ID,
          participant_ids: [CONTACT_JANE, SALE],
        });
        expect(fromAlias).toEqual(
          await translateOne({ ...fields, from: SALES }, FOUNDER),
        );
      },
    ));

  it("tells apart messages that have no Message-ID", async () => {
    const { activities } = await translateGmailPage(
      await pageOf([
        message({ id: "18c1", messageId: null }),
        message({ id: "18c2", messageId: null }),
      ]),
      query,
    );

    expect(activities).toHaveLength(2);
  });

  it.each<[string, Fields]>([
    ["mail between teammates", { from: SALES, to: FOUNDER }],
    ["mail with only unknown people", { from: STRANGER, to: SALES }],
    [
      "a display name that quotes a contact",
      { from: `"${JANE}" <${STRANGER}>` },
    ],
    ["a draft", { from: SALES, to: JANE, labelIds: ["DRAFT"] }],
    ["spam", { labelIds: ["SPAM"] }],
    ["trash", { labelIds: ["TRASH", "INBOX"] }],
    [
      "an automatic reply",
      { headers: [{ name: "Auto-Submitted", value: "auto-replied" }] },
    ],
    ["a promotion", { labelIds: ["INBOX", "CATEGORY_PROMOTIONS"] }],
    [
      "a newsletter",
      { headers: [{ name: "List-Id", value: "<news.example.test>" }] },
    ],
    [
      "mail with an unsubscribe link",
      {
        headers: [
          { name: "List-Unsubscribe", value: "<https://news.example.test/u>" },
        ],
      },
    ],
    ["bulk mail", { headers: [{ name: "Precedence", value: "Bulk" }] }],
  ])("skips %s as unrelated", async (_case, fields) => {
    const { activities, skipped } = await translateGmailPage(
      await pageOf([message(fields)]),
      query,
    );

    expect(activities).toEqual([]);
    expect(skipped).toMatchObject({ unrelated: 1 });
  });

  it("keeps personal mail with an ordinary precedence", async () => {
    const activity = await translateOne({
      labelIds: ["INBOX", "CATEGORY_PERSONAL"],
      headers: [{ name: "Precedence", value: "first-class" }],
    });

    expect(activity).toMatchObject({ contact_id: JANE_ID });
  });

  it.each<[string, unknown]>([
    ["no payload", null],
    ["no sender", message({ from: "" })],
    ["two senders", message({ from: `${JANE}, ${OMAR}` })],
    ["an unreadable sender", message({ from: `${JANE} <${OMAR}> <${JANE}>` })],
    [
      "a control character in the sender",
      message({ from: "a\u0000b@example.test" }),
    ],
    ["a non-numeric date", { ...message(), internalDate: "yesterday" }],
    ["a date far in the future", message({ at: "2999-01-01T00:00:00.000Z" })],
  ])("skips a message with %s as invalid", async (_case, payload) => {
    const { activities, skipped } = await translateGmailPage(
      await pageOf([payload]),
      query,
    );

    expect(activities).toEqual([]);
    expect(skipped).toMatchObject({ invalid: 1 });
  });
});
