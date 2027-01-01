import { readFileSync } from "node:fs";
import path from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { createRlsPostgres } from "./rlsPostgres.ts";
import { applyMigrations, createTestDatabase, poolOf } from "./testDatabase.ts";

const MIGRATION = "20261231020000_company_timeline.sql";
const AFTER_MIGRATION = "20261231020001";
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

const SUMMIT = 1;
const CLEARPATH = 2;
const HIDDEN = 9;

const LENA = 11;
const TOMAS = 12;
const PRIYA = 13;
const OTHER = 14;

const AT = "2026-12-20T15:00:00.000Z";
const SUBJECT = "Pricing call";
const CONTENT_HASH = "0".repeat(64);
const AGENT = { app_metadata: { actor_type: "agent" } };

const COLUMNS = [
  "id",
  "company_id",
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
  "inbox_address",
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

const insertNote = (
  database: PGlite,
  id: number,
  contact_id: number,
  date = AT,
) =>
  insertRow(database, "contact_notes", { id, contact_id, text: "Note", date });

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

const seedEveryBranch = async (
  database: PGlite,
  companyId: number,
  fixture_run_id: string | null = null,
) => {
  const contactId = companyId + 10;
  await insertRow(database, "companies", {
    id: companyId,
    name: "Practice",
    created_at: AT,
    fixture_run_id,
  });
  await insertRow(database, "contacts", {
    id: contactId,
    first_name: "Contact",
    company_id: companyId,
    fixture_run_id,
  });
  await insertRow(database, "contact_notes", {
    id: companyId,
    contact_id: contactId,
    text: "Handles disputes in house",
    date: AT,
    fixture_run_id,
  });
  await insertEvent(database, {
    id: companyId,
    company_id: companyId,
    fixture_run_id,
  });
  await insertEvent(database, {
    id: companyId + 100,
    contact_id: contactId,
    fixture_run_id,
  });
  await insertDraft(
    database,
    companyId,
    [{ recipients: [{ contact_id: contactId }] }],
    { fixture_run_id },
  );
  await insertRow(database, "deals", {
    id: companyId,
    name: "Pilot",
    stage: "initial",
    company_id: companyId,
    created_at: AT,
    fixture_run_id,
  });
  await insertRow(database, "deal_notes", {
    id: companyId,
    deal_id: companyId,
    text: "Sent the terms",
    date: AT,
    fixture_run_id,
  });
};

describe("company timeline", () => {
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

  const timelineOf = (companyId: number, page = "") =>
    queryAs(
      RILEY,
      `select * from public.company_timeline where company_id = $1
       order by occurred_at desc, id desc ${page}`,
      [companyId],
    );

  const linksOf = async (companyId: number) =>
    (await timelineOf(companyId))
      .map(({ id, contact_id }) => [id, contact_id])
      .sort();

  const insertPeople = async (companyOf: Record<number, number | null>) => {
    await database.exec(
      `insert into public.companies (id, name) values
         (${SUMMIT}, 'Summit Ortho'), (${CLEARPATH}, 'Clearpath RCM')`,
    );
    for (const [id, company_id] of Object.entries(companyOf)) {
      await insertRow(database, "contacts", {
        id,
        first_name: "Contact",
        company_id,
      });
    }
  };

  const insertMembership = (contact_id: number, company_id: number) =>
    insertRow(database, "contact_company_memberships", {
      contact_id,
      company_id,
      role: "Biller",
    });

  const insertAttendedEvent = async (
    { id, ...values }: Values,
    participants: number[],
  ) => {
    await insertEvent(database, { id, ...values });
    for (const contact_id of participants) {
      await insertRow(database, "crm_activity_participants", {
        event_id: id,
        contact_id,
      });
    }
  };

  it("returns each entry kind for the right company with person, contact, time and group", async () => {
    await queryAs(
      RILEY,
      `insert into public.companies (id, name, created_at) values
         (1, 'Summit Ortho', '2026-12-01T00:00:00Z'),
         (2, 'Clearpath RCM', '2026-12-01T00:00:00Z')`,
    );
    await queryAs(
      RILEY,
      `insert into public.contacts (id, first_name, company_id) values
         (11, 'Lena', 1), (12, 'Tomas', null), (13, 'Priya', 2)`,
    );
    await insertRow(database, "contact_company_memberships", {
      contact_id: TOMAS,
      company_id: SUMMIT,
      role: "Biller",
    });
    await queryAs(
      GROK,
      `insert into public.deals (id, name, stage, company_id, created_at) values
         (41, 'Summit pilot', 'initial', 1, '2026-12-02T00:00:00Z'),
         (42, 'Clearpath pilot', 'initial', 2, '2026-12-02T00:00:00Z')`,
      [],
      AGENT,
    );
    await queryAs(
      SAM,
      `insert into public.contact_notes (id, contact_id, text, date) values
         (21, 11, 'Disputes stay in house', '2026-12-03T00:00:00Z'),
         (23, 13, 'Clearpath note', '2026-12-03T00:00:00Z')`,
    );
    await queryAs(
      GROK,
      `insert into public.contact_notes (id, contact_id, text, date)
       values (22, 12, 'Two locations', '2026-12-04T00:00:00Z')`,
      [],
      AGENT,
    );
    await queryAs(
      SAM,
      `insert into public.deal_notes (id, deal_id, text, date) values
         (61, 41, 'Sent the terms', '2026-12-05T00:00:00Z'),
         (62, 42, 'Clearpath terms', '2026-12-05T00:00:00Z')`,
    );
    const events: Values[] = [
      { channel: "call", company_id: SUMMIT, contact_id: LENA },
      { channel: "email", contact_id: TOMAS },
      { channel: "text", contact_id: LENA },
      {
        channel: "meeting",
        contact_id: LENA,
        interest: "meeting_accepted",
        deal_id: 41,
        actor_type: "agent",
        actor_sales_id: grok,
      },
      { channel: "note", company_id: SUMMIT },
      { channel: "call", company_id: CLEARPATH, contact_id: PRIYA },
      { channel: "email", contact_id: PRIYA },
    ];
    for (const [index, event] of events.entries()) {
      await insertEvent(database, {
        id: 31 + index,
        occurred_at: new Date(Date.UTC(2026, 11, 6 + index)).toISOString(),
        actor_type: "human",
        actor_sales_id: riley,
        ...event,
      });
    }
    for (const [id, contact_id] of [
      [51, TOMAS],
      [52, PRIYA],
    ]) {
      await insertDraft(database, id, [
        {
          prepared_at: "2026-12-11T00:00:00Z",
          actor_type: "agent",
          actor_sales_id: grok,
          recipients: [{ contact_id }],
        },
      ]);
    }

    const entries = await timelineOf(SUMMIT);
    const clearpathEntries = await timelineOf(CLEARPATH);

    const entry = (
      source: string,
      day: number,
      kind: string,
      group: string,
      actor: [string, number],
      values: Values,
    ) => ({
      id: `${source}.${SUMMIT}`,
      company_id: SUMMIT,
      contact_id: null,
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
      inbox_address: null,
      outcome: null,
      subject: null,
      ...values,
    });
    const logged = (event_id: number, contact_id: number | null) => ({
      event_id,
      contact_id,
      direction: "inbound",
      summary: "Asked for a walkthrough",
    });
    const byRiley: [string, number] = ["person", riley];
    const bySam: [string, number] = ["person", sam];
    const byGrok: [string, number] = ["agent", grok];
    expect(entries).toEqual([
      entry("draft.51", 11, "draft", "outreach", byGrok, {
        draft_id: 51,
        contact_id: TOMAS,
        summary: "Intro",
      }),
      entry("event.35", 10, "note", "note", byRiley, logged(35, null)),
      entry("event.34", 9, "meeting", "outreach", byGrok, {
        ...logged(34, LENA),
        deal_id: 41,
        interest: "meeting_accepted",
      }),
      entry("event.33", 8, "text", "outreach", byRiley, logged(33, LENA)),
      entry("event.32", 7, "email", "outreach", byRiley, logged(32, TOMAS)),
      entry("event.31", 6, "call", "outreach", byRiley, logged(31, LENA)),
      entry("deal_note.61", 5, "deal_note", "note", bySam, {
        note_id: 61,
        deal_id: 41,
        summary: "Sent the terms",
      }),
      entry("contact_note.22", 4, "note", "note", byGrok, {
        note_id: 22,
        contact_id: TOMAS,
        summary: "Two locations",
      }),
      entry("contact_note.21", 3, "note", "note", bySam, {
        note_id: 21,
        contact_id: LENA,
        summary: "Disputes stay in house",
      }),
      entry("deal.41", 2, "deal_added", "record", byGrok, {
        deal_id: 41,
        summary: "Summit pilot",
      }),
      entry("company.1", 1, "company_added", "record", byRiley, {}),
    ]);
    expect(Object.keys(entries[0])).toEqual(COLUMNS);
    expect(clearpathEntries.map(({ id }) => id)).toEqual([
      "event.37.2",
      "event.36.2",
      "draft.52.2",
      "deal_note.62.2",
      "contact_note.23.2",
      "deal.42.2",
      "company.2.2",
    ]);
  });

  it("returns a captured email's subject to members and agents, and null for other entries", async () => {
    await seedEveryBranch(database, SUMMIT);
    await insertEvent(database, {
      id: 31,
      company_id: SUMMIT,
      subject: SUBJECT,
    });
    await insertEvent(database, {
      id: 32,
      contact_id: LENA,
      subject: "Re: Pricing call",
    });
    await insertEvent(database, { id: 33, contact_id: LENA, channel: "call" });
    const sql =
      "select id, subject from public.company_timeline where company_id = $1 order by id";

    const asMember = await queryAs(RILEY, sql, [SUMMIT]);
    const asAgent = await queryAs(GROK, sql, [SUMMIT], AGENT);

    expect(asMember).toEqual([
      { id: "company.1.1", subject: null },
      { id: "contact_note.1.1", subject: null },
      { id: "deal.1.1", subject: null },
      { id: "deal_note.1.1", subject: null },
      { id: "draft.1.1", subject: null },
      { id: "event.1.1", subject: null },
      { id: "event.101.1", subject: null },
      { id: "event.31.1", subject: SUBJECT },
      { id: "event.32.1", subject: "Re: Pricing call" },
      { id: "event.33.1", subject: null },
    ]);
    expect(asAgent).toEqual(asMember);
  });

  it("shows a held email's subject on the company it is resolved to", async () => {
    await insertPeople({});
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
      [71, null, SUMMIT, "The practice wrote it"],
    );

    const entries = await timelineOf(SUMMIT);
    expect(
      entries.filter(({ entry_kind }) => entry_kind === "email"),
    ).toMatchObject([{ event_id, subject: SUBJECT }]);
  });

  it("credits company_added to the creator in its insert audit, else to the company owner", async () => {
    await queryAs(
      GROK,
      "insert into public.companies (id, name) values (1, 'Added by an agent')",
      [],
      AGENT,
    );
    await queryAs(
      RILEY,
      "insert into public.companies (id, name) values (2, 'Added by a member')",
    );
    await database.query("update public.companies set sales_id = $1", [sam]);
    await database.query(
      `insert into public.companies (id, name, sales_id) values
         (3, 'Imported with an owner', $1), (4, 'Imported without an owner', null),
         (5, 'Not audited', $1)`,
      [sam],
    );
    await database.exec(
      "delete from public.crm_audit_events where entity_type = 'companies' and entity_id = 5",
    );

    const added = await queryAs(
      RILEY,
      `select company_id, actor_kind, actor_sales_id from public.company_timeline
       where entry_kind = 'company_added' order by company_id`,
    );

    expect(added).toEqual([
      { company_id: 1, actor_kind: "agent", actor_sales_id: grok },
      { company_id: 2, actor_kind: "person", actor_sales_id: riley },
      { company_id: 3, actor_kind: "person", actor_sales_id: sam },
      { company_id: 4, actor_kind: null, actor_sales_id: null },
      { company_id: 5, actor_kind: "person", actor_sales_id: sam },
    ]);
  });

  it("lists only entries the signed-in member can read", async () => {
    await seedEveryBranch(database, SUMMIT);
    await seedEveryBranch(database, HIDDEN, "other-run");
    const all = "select * from public.company_timeline order by id";

    const { rows: stored } = await database.query<Values>(all);
    const visible = await queryAs(RILEY, all);
    const [readable] = await queryAs(
      RILEY,
      `select
         array(select id from public.companies) as companies,
         array(select id from public.contacts) as contacts,
         array(select id from public.contact_notes) as notes,
         array(select id from public.crm_activity_events order by id) as events,
         array(select id from public.crm_outreach_drafts) as drafts,
         array(select id from public.deals) as deals,
         array(select id from public.deal_notes) as deal_notes`,
    );

    const idsOf = (rows: Values[]) => rows.map(({ id }) => id).sort();
    const entriesOf = (companyId: number) =>
      [
        `company.${companyId}`,
        `contact_note.${companyId}`,
        `deal.${companyId}`,
        `deal_note.${companyId}`,
        `draft.${companyId}`,
        `event.${companyId}`,
        `event.${companyId + 100}`,
      ].map((source) => `${source}.${companyId}`);
    expect(idsOf(stored)).toEqual(
      [...entriesOf(SUMMIT), ...entriesOf(HIDDEN)].sort(),
    );
    expect(idsOf(visible)).toEqual(entriesOf(SUMMIT).sort());
    expect(readable).toEqual({
      companies: [SUMMIT],
      contacts: [LENA],
      notes: [SUMMIT],
      events: [SUMMIT, SUMMIT + 100],
      drafts: [SUMMIT],
      deals: [SUMMIT],
      deal_notes: [SUMMIT],
    });
    expect(await queryAs(DISABLED, all)).toEqual([]);
    expect(await queryAs(STRANGER, all)).toEqual([]);
    await database.exec("set role anon");
    await expect(database.query(all)).rejects.toMatchObject({ code: "42501" });
  });

  it("keeps company-linked events on their company while notes and unlinked events follow a moving contact", async () => {
    await insertPeople({ [LENA]: SUMMIT, [TOMAS]: null, [OTHER]: null });
    await insertMembership(TOMAS, SUMMIT);
    await insertAttendedEvent(
      { id: 31, company_id: SUMMIT, contact_id: LENA },
      [TOMAS],
    );
    await insertEvent(database, { id: 32, contact_id: LENA });
    await insertEvent(database, { id: 33, contact_id: TOMAS });
    await insertAttendedEvent({ id: 34, contact_id: OTHER }, [LENA]);
    await insertNote(database, 21, LENA);
    await insertNote(database, 22, TOMAS);
    await insertDraft(database, 51, [{ recipients: [{ contact_id: LENA }] }]);
    const followingAt = (companyId: number) => [
      [`contact_note.21.${companyId}`, LENA],
      [`contact_note.22.${companyId}`, TOMAS],
      [`draft.51.${companyId}`, LENA],
      [`event.32.${companyId}`, LENA],
      [`event.33.${companyId}`, TOMAS],
      [`event.34.${companyId}`, LENA],
    ];

    const summitBefore = await linksOf(SUMMIT);
    const clearpathBefore = await linksOf(CLEARPATH);
    await database.query(
      "update public.contacts set company_id = $1 where id = $2",
      [CLEARPATH, LENA],
    );
    await database.query(
      "update public.contact_company_memberships set company_id = $1 where contact_id = $2",
      [CLEARPATH, TOMAS],
    );

    expect(summitBefore).toEqual(
      [
        ["company.1.1", null],
        ["event.31.1", LENA],
        ...followingAt(SUMMIT),
      ].sort(),
    );
    expect(clearpathBefore).toEqual([["company.2.2", null]]);
    expect(await linksOf(SUMMIT)).toEqual([
      ["company.1.1", null],
      ["event.31.1", LENA],
    ]);
    expect(await linksOf(CLEARPATH)).toEqual([
      ["company.2.2", null],
      ...followingAt(CLEARPATH),
    ]);
  });

  it("lists an entry once when it is linked to the company in two ways or to two of its people", async () => {
    await insertPeople({
      [LENA]: SUMMIT,
      [TOMAS]: SUMMIT,
      [PRIYA]: CLEARPATH,
    });
    await insertMembership(LENA, SUMMIT);
    await insertNote(database, 21, LENA);
    await insertAttendedEvent(
      { id: 31, company_id: SUMMIT, contact_id: TOMAS },
      [LENA, TOMAS],
    );
    await insertAttendedEvent({ id: 32, company_id: SUMMIT }, [LENA, TOMAS]);
    await insertAttendedEvent({ id: 33, contact_id: TOMAS }, [LENA, TOMAS]);
    await insertAttendedEvent({ id: 34, contact_id: PRIYA }, [TOMAS, LENA]);
    await insertAttendedEvent({ id: 35, contact_id: LENA }, [LENA]);
    await insertRow(database, "deals", {
      id: 41,
      name: "Pilot",
      stage: "initial",
      company_id: SUMMIT,
      contact_ids: [LENA, TOMAS, LENA],
    });
    await insertRow(database, "deal_notes", {
      id: 61,
      deal_id: 41,
      text: "Sent the terms",
      date: AT,
    });

    const summit = await linksOf(SUMMIT);
    const clearpath = await linksOf(CLEARPATH);

    expect(summit).toEqual([
      ["company.1.1", null],
      ["contact_note.21.1", LENA],
      ["deal.41.1", null],
      ["deal_note.61.1", null],
      ["event.31.1", TOMAS],
      ["event.32.1", null],
      ["event.33.1", TOMAS],
      ["event.34.1", LENA],
      ["event.35.1", LENA],
    ]);
    expect(clearpath).toEqual([
      ["company.2.2", null],
      ["event.34.2", PRIYA],
    ]);
  });

  it("lists a draft once per company, from the revision that first addressed its people", async () => {
    await insertPeople({
      [LENA]: SUMMIT,
      [TOMAS]: SUMMIT,
      [PRIYA]: CLEARPATH,
    });
    const versions: [string, number, number[]][] = [
      ["First", riley, [PRIYA]],
      ["Second", sam, [TOMAS, LENA]],
      ["Third", riley, [LENA, TOMAS]],
    ];
    await insertDraft(
      database,
      51,
      versions.map(([subject, actor_sales_id, people], index) => ({
        prepared_at: `2026-12-2${index}T00:00:00Z`,
        actor_type: "human",
        actor_sales_id,
        recipients: people.map((contact_id) => ({ contact_id, subject })),
      })),
    );

    const drafts = await queryAs(
      RILEY,
      `select id, contact_id, occurred_at, actor_sales_id, summary
       from public.company_timeline where entry_kind = 'draft' order by id`,
    );

    expect(drafts).toEqual([
      {
        id: "draft.51.1",
        contact_id: LENA,
        occurred_at: new Date("2026-12-21T00:00:00Z"),
        actor_sales_id: sam,
        summary: "Second",
      },
      {
        id: "draft.51.2",
        contact_id: PRIYA,
        occurred_at: new Date("2026-12-20T00:00:00Z"),
        actor_sales_id: riley,
        summary: "First",
      },
    ]);
  });

  it("never repeats or skips an entry across pages of 20 when times are equal", async () => {
    const times = [AT, "2026-12-19T15:00:00Z", "2026-12-18T15:00:00Z"];
    await insertPeople({ [LENA]: SUMMIT, [TOMAS]: SUMMIT });
    await database.query("update public.companies set created_at = $1", [
      times[2],
    ]);
    for (let index = 0; index < 11; index++) {
      const id = index + 1;
      const time = times[Math.floor(index / 4)];
      await insertNote(database, id, LENA, time);
      await insertAttendedEvent({ id, contact_id: LENA, occurred_at: time }, [
        TOMAS,
      ]);
      await insertDraft(database, id, [
        {
          prepared_at: time,
          recipients: [{ contact_id: LENA }, { contact_id: TOMAS }],
        },
      ]);
      await insertRow(database, "deals", {
        id,
        name: "Pilot",
        stage: "initial",
        company_id: SUMMIT,
        created_at: time,
      });
    }

    const pages = [
      await timelineOf(SUMMIT, "limit 20 offset 0"),
      await timelineOf(SUMMIT, "limit 20 offset 20"),
      await timelineOf(SUMMIT, "limit 20 offset 40"),
    ];

    const entries = pages.flat();
    expect(pages.map((page) => page.length)).toEqual([20, 20, 5]);
    expect(new Set(entries.map(({ id }) => id)).size).toBe(45);
    expect(entries).toEqual(await timelineOf(SUMMIT));
    for (const boundary of [20, 40]) {
      const [before, after] = entries.slice(boundary - 1, boundary + 1);
      expect(before.occurred_at).toEqual(after.occurred_at);
    }
  });

  it("returns inbox_address only for an inbound company event without a contact, when the company has one active shared address", async () => {
    const [NO_ADDRESS, ONE_ADDRESS, TWO_ADDRESSES] = [1, 2, 3];
    for (const companyId of [NO_ADDRESS, ONE_ADDRESS, TWO_ADDRESSES]) {
      await seedEveryBranch(database, companyId);
      await insertRow(database, "contact_channels", {
        company_id: companyId,
        kind: "phone",
        value: "(555) 010-0140",
      });
      await insertRow(database, "contact_channels", {
        company_id: companyId,
        kind: "email",
        value: "retired@example.invalid",
        retired_at: AT,
      });
      await insertRow(database, "contact_channels", {
        contact_id: companyId + 10,
        kind: "email",
        value: "direct@example.invalid",
      });
    }
    for (const [company_id, value] of [
      [ONE_ADDRESS, "frontdesk@example.invalid"],
      [TWO_ADDRESSES, "frontdesk@example.invalid"],
      [TWO_ADDRESSES, "billing@example.invalid"],
    ]) {
      await insertRow(database, "contact_channels", {
        company_id,
        kind: "email",
        value,
      });
    }
    await insertEvent(database, {
      id: 31,
      company_id: ONE_ADDRESS,
      direction: "outbound",
    });
    await insertEvent(database, {
      id: 32,
      company_id: ONE_ADDRESS,
      contact_id: ONE_ADDRESS + 10,
    });
    const addressesOf = async (companyId: number) =>
      Object.fromEntries(
        (await timelineOf(companyId)).map(({ id, inbox_address }) => [
          id,
          inbox_address,
        ]),
      );
    const everyBranch = (companyId: number, inboxAddress: string | null) => ({
      [`company.${companyId}.${companyId}`]: null,
      [`contact_note.${companyId}.${companyId}`]: null,
      [`deal.${companyId}.${companyId}`]: null,
      [`deal_note.${companyId}.${companyId}`]: null,
      [`draft.${companyId}.${companyId}`]: null,
      [`event.${companyId}.${companyId}`]: inboxAddress,
      [`event.${companyId + 100}.${companyId}`]: null,
    });

    const none = await addressesOf(NO_ADDRESS);
    const one = await addressesOf(ONE_ADDRESS);
    const two = await addressesOf(TWO_ADDRESSES);
    await database.exec(
      "update public.contact_channels set retired_at = now() where value = 'billing@example.invalid'",
    );
    const oneLeft = await addressesOf(TWO_ADDRESSES);

    expect(none).toEqual(everyBranch(NO_ADDRESS, null));
    expect(one).toEqual({
      ...everyBranch(ONE_ADDRESS, "frontdesk@example.invalid"),
      "event.31.2": null,
      "event.32.2": null,
    });
    expect(two).toEqual(everyBranch(TWO_ADDRESSES, null));
    expect(oneLeft).toEqual(
      everyBranch(TWO_ADDRESSES, "frontdesk@example.invalid"),
    );
  });

  it("never returns a private address, a mail header or a message body", async () => {
    await insertPeople({});
    await insertRow(database, "contacts", {
      id: LENA,
      first_name: "Lena",
      company_id: SUMMIT,
      email_jsonb: JSON.stringify([
        { email: "PRIVATE-lena@example.invalid", type: "Work" },
      ]),
      phone_jsonb: JSON.stringify([
        { number: "(555) 010-PRIVATE", type: "Work" },
      ]),
    });
    await insertEvent(database, {
      id: 31,
      company_id: SUMMIT,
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

    const entries = await timelineOf(SUMMIT);

    expect(entries.map(({ entry_kind }) => entry_kind).sort()).toEqual([
      "company_added",
      "draft",
      "email",
    ]);
    expect(JSON.stringify(entries)).not.toMatch(/PRIVATE|@/);
  });

  it("lists the three newest reference notes, activity events and company_added entries for Summit Ortho and Clearpath RCM", async () => {
    const reference = JSON.parse(readFileSync(PARITY_DATA, "utf8"));
    const idsByKey = (records: Values[]): Record<string, number> =>
      Object.fromEntries(records.map(({ key }, index) => [key, index + 1]));
    const salesIds: Record<string, number> = { riley, sam, grok };
    const companyIds = idsByKey(reference.companies);
    const contactIds = idsByKey(reference.contacts);
    const companyOf: Record<string, number> = Object.fromEntries(
      reference.contacts.map(({ key, company }: Record<string, string>) => [
        key,
        companyIds[company],
      ]),
    );
    for (const { key, name, sales, created_at } of reference.companies) {
      await insertRow(database, "companies", {
        id: companyIds[key],
        name,
        sales_id: salesIds[sales],
        created_at: created_at ?? "2026-11-01T09:00:00-05:00",
      });
    }
    for (const { key, first_name, last_name } of reference.contacts) {
      await insertRow(database, "contacts", {
        id: contactIds[key],
        first_name,
        last_name,
        company_id: companyOf[key],
      });
    }
    for (const { contact, sales, date, text } of reference.contact_notes) {
      await insertRow(database, "contact_notes", {
        contact_id: contactIds[contact],
        sales_id: salesIds[sales],
        date,
        text,
      });
    }
    for (const [index, event] of reference.activity_events.entries()) {
      const { contact, actor, ...values } = event;
      await insertEvent(database, {
        id: index + 1,
        contact_id: contactIds[contact],
        actor_type: actor ? "human" : "system",
        actor_sales_id: actor ? salesIds[actor] : null,
        ...values,
      });
    }
    for (const [index, deal] of reference.deals.entries()) {
      await insertRow(database, "deals", {
        id: index + 1,
        name: deal.name,
        stage: "initial",
        company_id: companyIds[deal.company],
        created_at: deal.created_at,
      });
      for (const { sales, date, text } of deal.notes ?? []) {
        await insertRow(database, "deal_notes", {
          deal_id: index + 1,
          sales_id: salesIds[sales],
          date,
          text,
        });
      }
    }
    for (const [index, draft] of reference.drafts.entries()) {
      await insertDraft(
        database,
        index + 1,
        draft.versions.map(({ prepared_by, prepared_at }: Values) => ({
          prepared_at,
          actor_type: prepared_by === "grok" ? "agent" : "human",
          actor_sales_id: salesIds[String(prepared_by)],
          recipients: draft.recipients.map(
            ({ contact, scope, address, body }: Record<string, string>) => ({
              contact_id: contactIds[contact],
              channel_scope: scope,
              company_id: scope === "shared" ? companyOf[contact] : null,
              recipient_address: address,
              subject: draft.subject,
              body,
            }),
          ),
        })),
        { channel: draft.channel },
      );
    }

    const summit = await timelineOf(companyIds.summit);
    const clearpath = await timelineOf(companyIds.clearpath);

    const kindsOf = (entries: Values[]) =>
      entries.map(({ entry_kind }) => entry_kind);
    const newestOf = (entries: Values[]) =>
      entries
        .filter(
          ({ entry_kind }) =>
            !["draft", "deal_added", "deal_note"].includes(String(entry_kind)),
        )
        .slice(0, 3)
        .map((entry) => [
          entry.entry_kind,
          entry.contact_id,
          entry.occurred_at,
          entry.actor_kind,
          entry.actor_sales_id,
          entry.direction,
          entry.interest,
          entry.summary,
        ]);
    expect(kindsOf(summit)).toEqual([
      "email",
      "note",
      "draft",
      "draft",
      "deal_note",
      "call",
      "deal_added",
      "deal_added",
      "company_added",
    ]);
    expect(kindsOf(clearpath)).toEqual([
      "email",
      "deal_added",
      "draft",
      "call",
      "deal_added",
      "company_added",
    ]);
    expect(newestOf(summit)).toEqual([
      [
        "email",
        contactIds.lena,
        new Date("2026-12-30T09:40:00-05:00"),
        null,
        null,
        "inbound",
        "meeting_accepted",
        "Wants to see how offers are calculated.",
      ],
      [
        "note",
        contactIds.lena,
        new Date("2026-12-30T08:15:00-05:00"),
        "person",
        sam,
        null,
        null,
        "Front office confirmed payer disputes are handled in house.",
      ],
      [
        "call",
        contactIds.lena,
        new Date("2026-12-23T11:00:00-05:00"),
        "person",
        riley,
        "outbound",
        null,
        "Left a voicemail with the office number.",
      ],
    ]);
    expect(newestOf(clearpath)).toEqual([
      [
        "email",
        contactIds.priya,
        new Date("2026-12-29T15:10:00-05:00"),
        null,
        null,
        "inbound",
        "expressed",
        "Asked for pricing for their own disputes team.",
      ],
      [
        "call",
        contactIds.mara,
        new Date("2026-12-09T11:00:00-05:00"),
        "person",
        sam,
        "outbound",
        null,
        "Eight people prepare offers by hand today.",
      ],
      [
        "company_added",
        null,
        new Date("2026-12-02T09:00:00-05:00"),
        "person",
        sam,
        null,
        null,
        null,
      ],
    ]);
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
    where table_name = 'company_timeline' and grantee <> grantor
    group by grantee order by grantee`);
  return rows;
};

it("adds only the view and its grants to a database with records", async () => {
  const database = await createTestDatabase({ until: MIGRATION });
  await database.exec(MEMBERS);
  await seedEveryBranch(database, SUMMIT);
  const catalogBefore = await readCatalog(database);
  const rowsBefore = await readRows(database);

  await applyMigrations(database, {
    from: MIGRATION,
    until: AFTER_MIGRATION,
  });

  const catalogAfter = await readCatalog(database);
  const isAdded = ({ name }: CatalogItem) =>
    !catalogBefore.some((existing) => existing.name === name);
  expect(rowsBefore.crm_activity_events).toHaveLength(2);
  expect(catalogAfter.filter(isAdded)).toMatchObject([
    { kind: "relation", name: "company_timeline" },
  ]);
  expect(catalogAfter.filter((item) => !isAdded(item))).toEqual(catalogBefore);
  expect(await readRows(database)).toEqual(rowsBefore);
  expect(await readGrants(database)).toEqual([
    { grantee: "authenticated", privileges: "SELECT" },
    { grantee: "service_role", privileges: "SELECT" },
  ]);
  await database.close();
}, 120_000);

it("changes only the timeline views, appending subject, when email subjects reach the timeline", async () => {
  const database = await createTestDatabase({ until: SUBJECT_MIGRATION });
  await seedEveryBranch(database, SUMMIT);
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
  const isTimeline = ({ name }: CatalogItem) => name === "company_timeline";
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
