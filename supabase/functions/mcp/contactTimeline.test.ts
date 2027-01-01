import { readFileSync } from "node:fs";
import path from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { createRlsPostgres } from "./rlsPostgres.ts";
import { applyMigrations, createTestDatabase, poolOf } from "./testDatabase.ts";

const MIGRATION = "20261231000000_contact_timeline.sql";
const AFTER_MIGRATION = "20261231000001";
const ATTRIBUTION_MIGRATION =
  "20261231000100_contact_timeline_draft_attribution.sql";
const AFTER_ATTRIBUTION_MIGRATION = "20261231000101";
const SUBJECT_MIGRATION = "20270101140000_crm_timeline_email_subject.sql";
const AFTER_SUBJECT_MIGRATION = "20270101140001";
const PARITY_DATA = path.resolve(
  import.meta.dirname,
  "../../../docs/design/crm-redesign/parity-data.json",
);

const RILEY = "00000000-0000-4000-8000-000000000001";
const SAM = "00000000-0000-4000-8000-000000000002";
const GROK = "00000000-0000-4000-8000-000000000003";
const DISABLED = "00000000-0000-4000-8000-000000000004";
const STRANGER = "00000000-0000-4000-8000-000000000099";

const LENA = 1;
const TOMAS = 2;
const HIDDEN = 9;

const AT = "2026-12-20T15:00:00.000Z";
const LINK = "https://mail.google.com/mail/u/0/#all/18c2f0a1b2c3d4e5";
const SUBJECT = "Pricing call";
const CONTENT_HASH = "0".repeat(64);

const COLUMNS = [
  "id",
  "contact_id",
  "occurred_at",
  "entry_kind",
  "entry_group",
  "actor_kind",
  "actor_sales_id",
  "direction",
  "summary",
  "interest",
  "source_url",
  "note_id",
  "draft_id",
  "deal_id",
  "event_id",
  "outcome",
  "subject",
];

const MEMBERS = `
  insert into auth.users (id, email, is_sso_user) values
    ('${RILEY}', 'riley@example.invalid', false),
    ('${SAM}', 'sam@example.invalid', true),
    ('${GROK}', 'grok@example.invalid', true),
    ('${DISABLED}', 'disabled@example.invalid', true);
  update public.sales set disabled = true where user_id = '${DISABLED}';
  insert into public.fixture_runs (run_id) values ('other-run');
`;

type Values = Record<string, unknown>;

interface DraftVersion {
  prepared_at?: string;
  actor_type?: string;
  actor_sales_id?: number | null;
  recipients: Values[];
}

const insertRow = async (
  database: PGlite,
  table: string,
  values: Values,
): Promise<void> => {
  const columns = Object.keys(values);
  await database.query(
    `insert into public.${table} (${columns}) overriding system value
     values (${columns.map((_, index) => `$${index + 1}`)})`,
    Object.values(values),
  );
};

const insertEvent = (database: PGlite, { id, ...values }: Values) =>
  insertRow(database, "crm_activity_events", {
    id,
    source: "test",
    source_event_id: `event-${id}`,
    channel: "email",
    direction: "inbound",
    occurred_at: AT,
    recorded_at: values.occurred_at ?? AT,
    summary: "Asked for a walkthrough",
    actor_type: "system",
    actor_id: "test",
    ...values,
  });

const insertDraft = async (
  database: PGlite,
  id: number,
  versions: DraftVersion[],
  { channel = "email", fixture_run_id = null }: Values = {},
) => {
  await insertRow(database, "crm_outreach_drafts", {
    id,
    channel,
    created_by_actor_type: "system",
    created_by_actor_id: "test",
    fixture_run_id,
  });
  for (const [index, { recipients, ...version }] of versions.entries()) {
    const revisionId = id * 10 + index;
    await insertRow(database, "crm_outreach_draft_revisions", {
      id: revisionId,
      draft_id: id,
      revision_number: index + 1,
      parent_revision_id: index === 0 ? null : revisionId - 1,
      content_hash: CONTENT_HASH,
      recipient_count: recipients.length,
      prepared_at: AT,
      actor_type: "system",
      actor_id: "test",
      fixture_run_id,
      ...version,
    });
    for (const recipient of recipients) {
      await insertRow(database, "crm_outreach_draft_recipients", {
        revision_id: revisionId,
        channel_scope: "direct",
        recipient_address: "recipient@example.invalid",
        subject: "Intro",
        body: "Would a short walkthrough help?",
        fixture_run_id,
        ...recipient,
      });
    }
    await database.query(
      "update public.crm_outreach_drafts set current_revision_id = $2, current_revision_number = $3 where id = $1",
      [id, revisionId, index + 1],
    );
  }
};

describe("contact timeline", () => {
  let template: PGlite;
  let database: PGlite;
  let riley: number;
  let sam: number;
  let grok: number;

  beforeAll(async () => {
    template = await createTestDatabase();
    await template.exec(MEMBERS);
    const { rows } = await template.query<{ id: number }>(
      "select id from public.sales order by user_id",
    );
    [riley, sam, grok] = rows.map(({ id }) => id);
    await insertRow(template, "contacts", { id: TOMAS, first_name: "Tomas" });
  }, 120_000);

  afterAll(() => template?.close());

  beforeEach(async () => {
    database = (await template.clone()) as PGlite;
  }, 30_000);

  afterEach(() => database.close());

  const queryAs = async (
    userId: string,
    sql: string,
    params: unknown[] = [],
    claims: Values = {},
  ) =>
    (await createRlsPostgres(poolOf(database), {
      ...claims,
      role: "authenticated",
      sub: userId,
    }).query(sql, params)) as Values[];

  const timelineOf = (contactId: number, page = "") =>
    queryAs(
      RILEY,
      `select * from public.contact_timeline where contact_id = $1
       order by occurred_at desc, id desc ${page}`,
      [contactId],
    );

  const insertLena = (values: Values = {}) =>
    insertRow(database, "contacts", {
      id: LENA,
      first_name: "Lena",
      first_seen: "2026-12-01T00:00:00.000Z",
      ...values,
    });

  const seedEveryBranch = async (
    contactId: number,
    fixture_run_id: string | null,
  ) => {
    await insertRow(database, "contact_notes", {
      id: contactId,
      contact_id: contactId,
      text: "Handles disputes in house",
      date: AT,
      fixture_run_id,
    });
    await insertEvent(database, {
      id: contactId,
      contact_id: contactId,
      fixture_run_id,
    });
    await insertDraft(
      database,
      contactId,
      [{ recipients: [{ contact_id: contactId }] }],
      { fixture_run_id },
    );
    await insertRow(database, "deals", {
      id: contactId,
      name: "Pilot",
      stage: "initial",
      contact_ids: [contactId],
      created_at: AT,
      fixture_run_id,
    });
  };

  it("lists only entries the signed-in member can read", async () => {
    await insertLena();
    await insertRow(database, "contacts", {
      id: HIDDEN,
      first_name: "Hidden",
      first_seen: AT,
      fixture_run_id: "other-run",
    });
    await seedEveryBranch(LENA, null);
    await seedEveryBranch(HIDDEN, "other-run");
    const all = "select * from public.contact_timeline order by id";

    const { rows: stored } = await database.query<Values>(all);
    const visible = await queryAs(RILEY, all);
    const [readable] = await queryAs(
      RILEY,
      `select
         array(select id from public.contacts order by id) as contacts,
         array(select id from public.contact_notes) as notes,
         array(select id from public.crm_activity_events) as events,
         array(select id from public.crm_outreach_drafts) as drafts,
         array(select id from public.deals) as deals`,
    );

    const idsOf = (rows: Values[], contactId: number) =>
      rows
        .filter(({ contact_id }) => contact_id === contactId)
        .map(({ id }) => id);
    const entriesOf = (contactId: number) =>
      ["contact", "contact_note", "deal", "draft", "event"].map(
        (source) => `${source}.${contactId}.${contactId}`,
      );
    expect(idsOf(stored, HIDDEN).sort()).toEqual(entriesOf(HIDDEN));
    expect(idsOf(visible, HIDDEN)).toEqual([]);
    expect(idsOf(visible, LENA).sort()).toEqual(entriesOf(LENA));
    expect(readable).toEqual({
      contacts: [LENA, TOMAS],
      notes: [LENA],
      events: [LENA],
      drafts: [LENA],
      deals: [LENA],
    });
    expect(await queryAs(DISABLED, all)).toEqual([]);
    expect(await queryAs(STRANGER, all)).toEqual([]);
    await database.exec("set role anon");
    await expect(database.query(all)).rejects.toMatchObject({ code: "42501" });
  });

  it("never repeats or skips an entry across pages of 20 when times are equal", async () => {
    const times = [AT, "2026-12-19T15:00:00Z", "2026-12-18T15:00:00Z"];
    await insertLena({ first_seen: times[2] });
    for (let index = 0; index < 11; index++) {
      const time = times[Math.floor(index / 4)];
      await insertRow(database, "contact_notes", {
        id: index + 1,
        contact_id: LENA,
        text: "Note",
        date: time,
      });
      await insertEvent(database, {
        id: index + 1,
        contact_id: index % 2 ? LENA : TOMAS,
        occurred_at: time,
      });
      await insertRow(database, "crm_activity_participants", {
        event_id: index + 1,
        contact_id: LENA,
      });
      await insertDraft(database, index + 1, [
        { prepared_at: time, recipients: [{ contact_id: LENA }] },
      ]);
      await insertRow(database, "deals", {
        id: index + 1,
        name: "Pilot",
        stage: "initial",
        contact_ids: [LENA],
        created_at: time,
      });
    }

    const pages = [
      await timelineOf(LENA, "limit 20 offset 0"),
      await timelineOf(LENA, "limit 20 offset 20"),
      await timelineOf(LENA, "limit 20 offset 40"),
    ];

    const entries = pages.flat();
    expect(pages.map((page) => page.length)).toEqual([20, 20, 5]);
    expect(new Set(entries.map(({ id }) => id)).size).toBe(45);
    expect(entries).toEqual(await timelineOf(LENA));
    for (const boundary of [20, 40]) {
      const [before, after] = entries.slice(boundary - 1, boundary + 1);
      expect(before.occurred_at).toEqual(after.occurred_at);
    }
  });

  it("returns each entry kind with its group, actor, summary, interest and ids", async () => {
    const agent = { app_metadata: { actor_type: "agent" } };
    await queryAs(
      RILEY,
      "insert into public.contacts (id, first_name, first_seen) values ($1, 'Lena', $2)",
      [LENA, "2026-12-01T00:00:00Z"],
    );
    await queryAs(
      GROK,
      `insert into public.deals (id, name, stage, contact_ids, created_at)
       values (41, 'Summit pilot', 'initial', array[1, 1, null, 2]::bigint[], '2026-12-02T00:00:00Z')`,
      [],
      agent,
    );
    await queryAs(
      SAM,
      `insert into public.contact_notes (id, contact_id, text, date)
       values (21, 1, 'Disputes stay in house', '2026-12-03T00:00:00Z')`,
    );
    await queryAs(
      GROK,
      `insert into public.contact_notes (id, contact_id, text, date)
       values (22, 1, 'Two locations', '2026-12-04T00:00:00Z')`,
      [],
      agent,
    );
    const human = { actor_type: "human", actor_sales_id: riley };
    const events: Values[] = [
      { channel: "note", summary: "Logged note" },
      {
        channel: "call",
        summary: "Left a voicemail",
        direction: "outbound",
        outcome: "left_message",
      },
      { channel: "text", summary: "Sent a reminder", direction: "outbound" },
      { channel: "email", summary: "Asked for pricing", interest: "expressed" },
      {
        channel: "meeting",
        summary: "Accepted a walkthrough",
        interest: "meeting_accepted",
        deal_id: 41,
        actor_type: "agent",
        actor_sales_id: grok,
      },
    ];
    for (const [index, event] of events.entries()) {
      await insertEvent(database, {
        id: 31 + index,
        contact_id: LENA,
        occurred_at: `2026-12-0${5 + index}T00:00:00Z`,
        ...human,
        ...event,
      });
    }
    await insertDraft(database, 51, [
      {
        prepared_at: "2026-12-10T00:00:00Z",
        actor_type: "agent",
        actor_sales_id: grok,
        recipients: [{ contact_id: LENA, subject: "First title" }],
      },
      {
        prepared_at: "2026-12-12T00:00:00Z",
        ...human,
        recipients: [{ contact_id: LENA, subject: "Second title" }],
      },
    ]);
    await insertDraft(
      database,
      52,
      [
        {
          prepared_at: "2026-12-11T00:00:00Z",
          ...human,
          recipients: [
            {
              contact_id: LENA,
              subject: null,
              recipient_address: "(555) 010-0142",
            },
          ],
        },
      ],
      { channel: "text" },
    );

    const entries = await timelineOf(LENA);

    const entry = (
      id: string,
      day: number,
      kind: string,
      group: string,
      actor: [string, number],
      values: Values,
    ) => ({
      id: `${id}.${LENA}`,
      contact_id: LENA,
      occurred_at: new Date(Date.UTC(2026, 11, day)),
      entry_kind: kind,
      entry_group: group,
      actor_kind: actor[0],
      actor_sales_id: actor[1],
      direction: null,
      summary: null,
      interest: null,
      source_url: null,
      note_id: null,
      draft_id: null,
      deal_id: null,
      event_id: null,
      outcome: null,
      subject: null,
      ...values,
    });
    const byRiley: [string, number] = ["person", riley];
    const bySam: [string, number] = ["person", sam];
    const byGrok: [string, number] = ["agent", grok];
    expect(entries).toEqual([
      entry("draft.52", 11, "draft", "outreach", byRiley, { draft_id: 52 }),
      entry("draft.51", 10, "draft", "outreach", byGrok, {
        draft_id: 51,
        summary: "First title",
      }),
      entry("event.35", 9, "meeting", "outreach", byGrok, {
        event_id: 35,
        deal_id: 41,
        direction: "inbound",
        interest: "meeting_accepted",
        summary: "Accepted a walkthrough",
      }),
      entry("event.34", 8, "email", "outreach", byRiley, {
        event_id: 34,
        direction: "inbound",
        interest: "expressed",
        summary: "Asked for pricing",
      }),
      entry("event.33", 7, "text", "outreach", byRiley, {
        event_id: 33,
        direction: "outbound",
        summary: "Sent a reminder",
      }),
      entry("event.32", 6, "call", "outreach", byRiley, {
        event_id: 32,
        direction: "outbound",
        summary: "Left a voicemail",
        outcome: "left_message",
      }),
      entry("event.31", 5, "note", "note", byRiley, {
        event_id: 31,
        direction: "inbound",
        summary: "Logged note",
      }),
      entry("contact_note.22", 4, "note", "note", byGrok, {
        note_id: 22,
        summary: "Two locations",
      }),
      entry("contact_note.21", 3, "note", "note", bySam, {
        note_id: 21,
        summary: "Disputes stay in house",
      }),
      entry("deal.41", 2, "deal_added", "record", byGrok, {
        deal_id: 41,
        summary: "Summit pilot",
      }),
      entry("contact.1", 1, "contact_added", "record", byRiley, {}),
    ]);
  });

  it("returns a captured email's subject to members and agents, and null for other entries", async () => {
    await insertLena();
    await seedEveryBranch(LENA, null);
    await insertEvent(database, { id: 31, contact_id: LENA, subject: SUBJECT });
    await insertEvent(database, { id: 32, contact_id: LENA, channel: "call" });
    const sql =
      "select id, subject from public.contact_timeline where contact_id = $1 order by id";

    const asMember = await queryAs(RILEY, sql, [LENA]);
    const asAgent = await queryAs(GROK, sql, [LENA], {
      app_metadata: { actor_type: "agent" },
    });

    expect(asMember).toEqual([
      { id: "contact.1.1", subject: null },
      { id: "contact_note.1.1", subject: null },
      { id: "deal.1.1", subject: null },
      { id: "draft.1.1", subject: null },
      { id: "event.1.1", subject: null },
      { id: "event.31.1", subject: SUBJECT },
      { id: "event.32.1", subject: null },
    ]);
    expect(asAgent).toEqual(asMember);
  });

  it("shows a held email's subject on the contact it is resolved to", async () => {
    await insertLena();
    await insertRow(database, "crm_match_queue", {
      id: 71,
      source: "gmail",
      source_event_id: "held-email",
      channel: "email",
      direction: "inbound",
      occurred_at: AT,
      summary: "Received a sales email",
      subject: SUBJECT,
    });

    const [{ event_id }] = await queryAs(
      RILEY,
      "select * from public.resolve_crm_match($1, $2, $3, $4)",
      [71, LENA, null, "Lena wrote it"],
    );

    const entries = await timelineOf(LENA);
    expect(
      entries.filter(({ entry_kind }) => entry_kind === "email"),
    ).toMatchObject([{ event_id, subject: SUBJECT }]);
  });

  it("credits the revision that first addressed a contact added in a later revision", async () => {
    await insertLena();
    await insertDraft(database, 51, [
      {
        prepared_at: "2026-12-10T00:00:00Z",
        actor_type: "agent",
        actor_sales_id: grok,
        recipients: [{ contact_id: LENA, subject: "Rev 1 for Lena" }],
      },
      {
        prepared_at: "2026-12-12T00:00:00Z",
        actor_type: "human",
        actor_sales_id: riley,
        recipients: [
          { contact_id: LENA, subject: "Rev 2 for Lena" },
          { contact_id: TOMAS, subject: "Rev 2 added Tomas" },
        ],
      },
    ]);

    const draftsOf = async (contactId: number) =>
      (await timelineOf(contactId))
        .filter(({ entry_kind }) => entry_kind === "draft")
        .map(({ id, occurred_at, actor_kind, actor_sales_id, summary }) => ({
          id,
          occurred_at,
          actor_kind,
          actor_sales_id,
          summary,
        }));

    expect(await draftsOf(TOMAS)).toEqual([
      {
        id: "draft.51.2",
        occurred_at: new Date("2026-12-12T00:00:00Z"),
        actor_kind: "person",
        actor_sales_id: riley,
        summary: "Rev 2 added Tomas",
      },
    ]);
    expect(await draftsOf(LENA)).toEqual([
      {
        id: "draft.51.1",
        occurred_at: new Date("2026-12-10T00:00:00Z"),
        actor_kind: "agent",
        actor_sales_id: grok,
        summary: "Rev 1 for Lena",
      },
    ]);
  });

  it("lists an event once whether it matches directly, as a participant, or both", async () => {
    await insertLena();
    await insertEvent(database, { id: 31, contact_id: TOMAS });
    await insertEvent(database, { id: 32, contact_id: LENA });
    for (const event_id of [31, 32]) {
      for (const contact_id of [LENA, TOMAS]) {
        await insertRow(database, "crm_activity_participants", {
          event_id,
          contact_id,
        });
      }
    }

    const eventsOf = async (contactId: number) =>
      (await timelineOf(contactId))
        .filter(({ event_id }) => event_id !== null)
        .map(({ id }) => id);

    expect(await eventsOf(LENA)).toEqual(["event.32.1", "event.31.1"]);
    expect(await eventsOf(TOMAS)).toEqual(["event.32.2", "event.31.2"]);
  });

  it("returns no actor when it is unknown, never the record's owner", async () => {
    await insertLena({ sales_id: riley });
    await seedEveryBranch(LENA, null);
    await database.query("update public.deals set sales_id = $1", [riley]);

    const withSystemAudit = await timelineOf(LENA);
    await database.exec("delete from public.crm_audit_events");
    const withoutAudit = await timelineOf(LENA);

    for (const entries of [withSystemAudit, withoutAudit]) {
      expect(entries.map(({ entry_kind }) => entry_kind).sort()).toEqual([
        "contact_added",
        "deal_added",
        "draft",
        "email",
        "note",
      ]);
      for (const { actor_kind, actor_sales_id } of entries) {
        expect({ actor_kind, actor_sales_id }).toEqual({
          actor_kind: null,
          actor_sales_id: null,
        });
      }
    }
  });

  it("dates an undated contact or note from its creation, and omits it when that is unknown", async () => {
    await insertLena({ first_seen: null });
    await insertRow(database, "contact_notes", {
      id: 21,
      contact_id: LENA,
      text: "Undated",
      date: null,
    });
    const { rows: created } = await database.query(
      `select case entity_type when 'contacts' then 'contact_added' else 'note' end as entry_kind, occurred_at
       from public.crm_audit_events
       where (entity_type, entity_id) in (('contacts', 1), ('contact_notes', 21))`,
    );

    const dated = await timelineOf(LENA);
    await database.exec("delete from public.crm_audit_events");
    const undated = await timelineOf(LENA);

    expect(created).toHaveLength(2);
    expect(
      dated.map(({ entry_kind, occurred_at }) => ({ entry_kind, occurred_at })),
    ).toEqual(expect.arrayContaining(created));
    expect(dated).toHaveLength(2);
    expect(undated).toEqual([]);
  });

  it("lists the reference records for Lena Ortiz newest first", async () => {
    const reference = JSON.parse(readFileSync(PARITY_DATA, "utf8"));
    const salesIds: Record<string, number> = { riley, sam, grok };
    const userIds: Record<string, string> = { riley: RILEY, sam: SAM };
    const contactIds: Record<string, number> = {
      lena: LENA,
      tomas: TOMAS,
      "summit-office": 3,
    };
    const isListed = ({ contact }: Values) => String(contact) in contactIds;
    const lena = reference.contacts.find(({ key }: Values) => key === "lena");
    await insertLena({ first_seen: lena.first_seen });
    await insertRow(database, "contacts", { id: 3, first_name: "Office" });
    for (const note of reference.contact_notes.filter(isListed)) {
      await insertRow(database, "contact_notes", {
        contact_id: contactIds[note.contact],
        sales_id: salesIds[note.sales],
        date: note.date,
        text: note.text,
      });
    }
    for (const [index, event] of reference.activity_events
      .filter(isListed)
      .entries()) {
      const { contact, actor, ...values } = event;
      await insertEvent(database, {
        id: index + 1,
        contact_id: contactIds[contact],
        actor_type: actor ? "human" : "system",
        actor_sales_id: actor ? salesIds[actor] : null,
        ...values,
      });
    }
    const drafts = reference.drafts.filter(({ recipients }: DraftVersion) =>
      recipients.every(isListed),
    );
    for (const [index, draft] of drafts.entries()) {
      await insertDraft(
        database,
        index + 1,
        draft.versions.map(({ prepared_by, prepared_at }: Values) => ({
          prepared_at,
          actor_type: prepared_by === "grok" ? "agent" : "human",
          actor_sales_id: salesIds[String(prepared_by)],
          recipients: draft.recipients.map((recipient: Values) => ({
            contact_id: contactIds[String(recipient.contact)],
            subject: draft.subject,
            body: recipient.body,
            recipient_address: recipient.address,
          })),
        })),
      );
    }
    for (const deal of reference.deals.filter(
      ({ contacts = [] }: { contacts?: string[] }) => contacts.includes("lena"),
    )) {
      await queryAs(
        userIds[deal.sales],
        `insert into public.deals (name, stage, contact_ids, created_at)
         values ($1, 'initial', $2::bigint[], $3)`,
        [
          deal.name,
          deal.contacts.map((key: string) => contactIds[key]),
          deal.created_at,
        ],
      );
    }

    const entries = await timelineOf(LENA);

    expect(drafts.map(({ key }: Values) => key)).toEqual(["call", "underpaid"]);
    expect(
      entries.map(({ entry_kind, actor_sales_id, interest, summary }) => [
        entry_kind,
        actor_sales_id,
        interest,
        summary,
      ]),
    ).toEqual([
      [
        "email",
        null,
        "meeting_accepted",
        "Wants to see how offers are calculated.",
      ],
      [
        "note",
        sam,
        null,
        "Front office confirmed payer disputes are handled in house.",
      ],
      ["draft", sam, null, "Following up on our call"],
      ["call", riley, null, "Left a voicemail with the office number."],
      ["deal_added", riley, null, "Summit Ortho pilot"],
      ["contact_added", null, null, null],
    ]);
  });

  it("returns a source link only for the entry's own link", async () => {
    await insertLena({ linkedin_url: "https://linkedin.example/lena" });
    await seedEveryBranch(LENA, null);
    await insertEvent(database, {
      id: 31,
      contact_id: LENA,
      deal_id: LENA,
      source_url: LINK,
    });

    const entries = await timelineOf(LENA);

    expect(entries).toHaveLength(6);
    expect(
      entries
        .filter(({ source_url }) => source_url !== null)
        .map(({ id, source_url }) => ({ id, source_url })),
    ).toEqual([{ id: "event.31.1", source_url: LINK }]);
  });

  it("never returns an address, a mail header or a message body", async () => {
    await insertLena({
      background: "PRIVATE background",
      linkedin_url: "https://linkedin.example/PRIVATE",
      email_jsonb: [{ email: "PRIVATE-lena@example.invalid", type: "Work" }],
      phone_jsonb: [{ number: "(555) 010-PRIVATE", type: "Work" }],
    });
    await insertEvent(database, {
      id: 31,
      contact_id: LENA,
      source_event_id: "PRIVATE-message-id@example.invalid",
      actor_id: "PRIVATE-actor@example.invalid",
    });
    await insertDraft(database, 51, [
      {
        recipients: [
          {
            contact_id: LENA,
            recipient_address: "PRIVATE-draft@example.invalid",
            body: "PRIVATE draft body",
          },
        ],
      },
    ]);

    const entries = await timelineOf(LENA);

    expect(entries.map(({ entry_kind }) => entry_kind).sort()).toEqual([
      "contact_added",
      "draft",
      "email",
    ]);
    for (const entry of entries) {
      expect(Object.keys(entry)).toEqual(COLUMNS);
    }
    expect(JSON.stringify(entries)).not.toMatch(
      /PRIVATE|@|From:|Message-ID|linkedin/i,
    );
  });
});

interface CatalogItem {
  kind: string;
  name: string;
  definition: unknown[];
}

const readCatalog = async (database: PGlite) => {
  const { rows } = await database.query<CatalogItem>(`
    select 'relation' as kind, relation.oid::regclass::text as name,
      jsonb_build_array(relation.relkind, relation.relacl::text, relation.reloptions,
        relation.relrowsecurity, pg_get_viewdef(relation.oid),
        (select jsonb_agg(jsonb_build_array(attname, atttypid::regtype, attnotnull, attacl::text) order by attnum)
         from pg_attribute where attrelid = relation.oid and attnum > 0)) as definition
    from pg_class as relation
    where relation.relnamespace in ('public'::regnamespace, 'crm_private'::regnamespace)
    union all
    select 'function', oid::regprocedure::text, jsonb_build_array(md5(prosrc), proacl::text)
    from pg_proc
    where pronamespace in ('public'::regnamespace, 'crm_private'::regnamespace)
    union all
    select 'constraint', conrelid::regclass || '.' || conname, to_jsonb(pg_get_constraintdef(oid))
    from pg_constraint where conrelid <> 0
    union all
    select 'trigger', tgrelid::regclass || '.' || tgname, to_jsonb(pg_get_triggerdef(oid))
    from pg_trigger where not tgisinternal
    union all
    select 'policy', schemaname || '.' || tablename || '.' || policyname, to_jsonb(policy)
    from pg_policies as policy
    order by 1, 2`);
  return rows;
};

const readRows = async (database: PGlite) => {
  const { rows: tables } = await database.query<{ name: string }>(`
    select oid::regclass::text as name from pg_class
    where relkind = 'r' and relnamespace in ('public'::regnamespace, 'crm_private'::regnamespace)
    order by 1`);
  const stored: Record<string, unknown[]> = {};
  for (const { name } of tables) {
    const { rows } = await database.query<{ row: string }>(
      `select record::text as row from ${name} as record order by 1`,
    );
    stored[name] = rows;
  }
  return stored;
};

const readGrants = async (database: PGlite) => {
  const { rows } = await database.query(`
    select grantee, string_agg(privilege_type, ',' order by privilege_type) as privileges
    from information_schema.role_table_grants
    where table_name = 'contact_timeline' and grantee <> grantor
    group by grantee order by grantee`);
  return rows;
};

it("adds only the view and its grants to a database with records", async () => {
  const database = await createTestDatabase({ until: MIGRATION });
  await database.exec(MEMBERS);
  await insertRow(database, "contacts", { id: LENA, first_name: "Lena" });
  await insertRow(database, "contact_notes", {
    contact_id: LENA,
    text: "Two locations",
  });
  await insertRow(database, "deals", {
    name: "Pilot",
    stage: "initial",
    contact_ids: [LENA],
  });
  await insertEvent(database, { id: 1, contact_id: LENA });
  await insertDraft(database, 1, [{ recipients: [{ contact_id: LENA }] }]);

  const catalogBefore = await readCatalog(database);
  const rowsBefore = await readRows(database);

  await applyMigrations(database, {
    from: MIGRATION,
    until: AFTER_MIGRATION,
  });

  const catalogAfter = await readCatalog(database);
  const isAdded = ({ name }: { name: string }) =>
    !catalogBefore.some((existing) => existing.name === name);
  expect(rowsBefore.crm_activity_events).toHaveLength(1);
  expect(catalogAfter.filter(isAdded)).toMatchObject([
    { kind: "relation", name: "contact_timeline" },
  ]);
  expect(catalogAfter.filter((item) => !isAdded(item))).toEqual(catalogBefore);
  expect(await readRows(database)).toEqual(rowsBefore);
  expect(await readGrants(database)).toEqual([
    { grantee: "authenticated", privileges: "SELECT" },
    { grantee: "service_role", privileges: "SELECT" },
  ]);
  await database.close();
}, 120_000);

it("changes only the view definition when draft attribution is corrected", async () => {
  const database = await createTestDatabase({ until: ATTRIBUTION_MIGRATION });
  await insertRow(database, "contacts", { id: LENA, first_name: "Lena" });
  await insertRow(database, "contacts", { id: TOMAS, first_name: "Tomas" });
  await insertDraft(database, 1, [
    { recipients: [{ contact_id: LENA }] },
    { recipients: [{ contact_id: LENA }, { contact_id: TOMAS }] },
  ]);
  const catalogBefore = await readCatalog(database);
  const rowsBefore = await readRows(database);

  await applyMigrations(database, {
    from: ATTRIBUTION_MIGRATION,
    until: AFTER_ATTRIBUTION_MIGRATION,
  });

  const catalogAfter = await readCatalog(database);
  const isTimeline = ({ name }: CatalogItem) => name === "contact_timeline";
  const [before] = catalogBefore.filter(isTimeline);
  const [after] = catalogAfter.filter(isTimeline);
  const [kind, acl, options, rowSecurity, , columns] = before.definition;
  expect(options).toEqual(["security_invoker=on"]);
  expect(after.definition).toEqual([
    kind,
    acl,
    options,
    rowSecurity,
    expect.any(String),
    columns,
  ]);
  expect(after.definition).not.toEqual(before.definition);
  expect(catalogAfter.filter((item) => !isTimeline(item))).toEqual(
    catalogBefore.filter((item) => !isTimeline(item)),
  );
  expect(rowsBefore.crm_outreach_draft_revisions).toHaveLength(2);
  expect(await readRows(database)).toEqual(rowsBefore);
  expect(await readGrants(database)).toEqual([
    { grantee: "authenticated", privileges: "SELECT" },
    { grantee: "service_role", privileges: "SELECT" },
  ]);
  await database.close();
}, 120_000);

it("changes only the timeline views, appending subject, when email subjects reach the timeline", async () => {
  const database = await createTestDatabase({ until: SUBJECT_MIGRATION });
  await insertRow(database, "contacts", { id: LENA, first_name: "Lena" });
  await insertEvent(database, { id: 1, contact_id: LENA });
  await database.query("update public.crm_activity_events set subject = $1", [
    SUBJECT,
  ]);
  const catalogBefore = await readCatalog(database);
  const rowsBefore = await readRows(database);

  await applyMigrations(database, {
    from: SUBJECT_MIGRATION,
    until: AFTER_SUBJECT_MIGRATION,
  });

  const catalogAfter = await readCatalog(database);
  const isTimeline = ({ name }: CatalogItem) => name === "contact_timeline";
  const [before] = catalogBefore.filter(isTimeline);
  const [after] = catalogAfter.filter(isTimeline);
  const [kind, acl, options, rowSecurity, , columns] = before.definition;
  expect(options).toEqual(["security_invoker=on"]);
  expect(after.definition).toEqual([
    kind,
    acl,
    options,
    rowSecurity,
    expect.any(String),
    [...(columns as unknown[]), ["subject", "text", false, null]],
  ]);
  const isOther = ({ name }: CatalogItem) =>
    !["contact_timeline", "company_timeline"].includes(name);
  expect(catalogAfter.filter(isOther)).toEqual(catalogBefore.filter(isOther));
  expect(await readRows(database)).toEqual(rowsBefore);
  expect(await readGrants(database)).toEqual([
    { grantee: "authenticated", privileges: "SELECT" },
    { grantee: "service_role", privileges: "SELECT" },
  ]);
  await database.close();
}, 120_000);
