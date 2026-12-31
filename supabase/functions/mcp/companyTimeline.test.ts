import type { PGlite } from "@electric-sql/pglite";
import { createRlsPostgres } from "./rlsPostgres.ts";
import { applyMigrations, createTestDatabase, poolOf } from "./testDatabase.ts";

const MIGRATION = "20261231020000_company_timeline.sql";
const AFTER_MIGRATION = "20261231020001";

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

const AT = "2026-12-20T15:00:00.000Z";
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

  const timelineOf = (companyId: number) =>
    queryAs(
      RILEY,
      `select * from public.company_timeline where company_id = $1
       order by occurred_at desc, id desc`,
      [companyId],
    );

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
