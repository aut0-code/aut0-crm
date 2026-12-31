import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase } from "../../supabase/functions/mcp/testDatabase.ts";
import { DESIGN_PARITY_PASSWORD, readParityData } from "./designParityRows.ts";
import type { Connection } from "./seedCRM.ts";
import { seedDesignParity } from "./seedDesignParity.ts";

const AUTH_COLUMNS = `
  alter table auth.users
    add column instance_id uuid,
    add column aud text,
    add column role text,
    add column encrypted_password text,
    add column email_confirmed_at timestamptz,
    add column updated_at timestamptz,
    add column confirmation_token text,
    add column recovery_token text,
    add column email_change_token_new text,
    add column email_change text,
    add column banned_until timestamptz,
    add column deleted_at timestamptz;
`;

const SKIPPED = ["contact_channels.type"];

const TOTALS = {
  companies: 61,
  providers: 54,
  rcm_companies: 7,
  contacts: 214,
  deals: 11,
  open_deals: 6,
  pending_drafts: 3,
  "stage_estimates.initial": 82000,
  "stage_estimates.in-discussion": 305720,
  "stage_estimates.won": 207000,
};

const data = readParityData();

const openDatabase = async () => {
  const database = await createTestDatabase();
  await database.exec(AUTH_COLUMNS);
  const connection: Connection = {
    query: async (sql) => ({
      rows: (await database.query<Record<string, unknown>>(sql)).rows,
    }),
  };
  return { database, connection };
};

const snapshot = async ({ query }: Connection) => {
  const { rows: tables } = await query(`
    select format('%I.%I', schemaname, tablename) as name from pg_tables
    where schemaname in ('public', 'crm_private', 'auth')`);
  const entries: [unknown, unknown][] = [];
  for (const { name } of tables) {
    const { rows } = await query(
      `select jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text) as content from ${name} t`,
    );
    entries.push([name, rows[0].content]);
  }
  return Object.fromEntries(entries);
};

describe("the design parity seed", () => {
  let database: PGlite;
  let connection: Connection;
  let first: Awaited<ReturnType<typeof seedDesignParity>>;

  const rowsOf = async (sql: string) => (await connection.query(sql)).rows;

  const rowsAsRiley = async (sql: string) => {
    const [{ user_id }] = await rowsOf(
      "select user_id from public.sales where email = 'riley.chen@example.com'",
    );
    await database.exec("begin");
    try {
      await database.query(
        "select set_config('request.jwt.claims', $1, true), set_config('role', 'authenticated', true)",
        [JSON.stringify({ sub: user_id })],
      );
      return (await database.query<Record<string, unknown>>(sql)).rows;
    } finally {
      await database.exec("rollback");
    }
  };

  beforeAll(async () => {
    ({ database, connection } = await openDatabase());
    first = await seedDesignParity(connection);
  }, 120_000);

  afterAll(() => database?.close());

  it("reports the expected totals and the values without a column", () => {
    expect(first).toEqual({
      status: "created",
      totals: TOTALS,
      skipped: SKIPPED,
    });
  });

  it("writes nothing the second time", async () => {
    const before = await snapshot(connection);

    const second = await seedDesignParity(connection);

    expect(second).toEqual({ ...first, status: "unchanged" });
    expect(await snapshot(connection)).toEqual(before);
  });

  it("shows Riley Chen 214 contacts with the latest three on top", async () => {
    const contacts = await rowsAsRiley(
      "select concat_ws(' ', first_name, last_name) as name from public.contacts_summary order by last_seen desc",
    );

    expect(contacts).toHaveLength(214);
    expect(contacts.slice(0, 3)).toEqual([
      { name: "Lena Ortiz" },
      { name: "Priya Nair" },
      { name: "Marcus Webb" },
    ]);
  });

  it("credits each entry of Lena Ortiz's timeline to the person the reference shows", async () => {
    const entries = await rowsAsRiley(`
      select entry.entry_kind as kind, entry.actor_kind, member.first_name as actor
      from public.contact_timeline entry
      join public.contacts contact on contact.id = entry.contact_id
      left join public.sales member on member.id = entry.actor_sales_id
      where contact.last_name = 'Ortiz' and entry.entry_kind <> 'contact_added'
      order by entry.occurred_at desc, entry.id desc`);

    expect(entries).toEqual([
      { kind: "email", actor_kind: null, actor: null },
      { kind: "note", actor_kind: "person", actor: "Sam" },
      { kind: "draft", actor_kind: "person", actor: "Sam" },
      { kind: "call", actor_kind: "person", actor: "Riley" },
      { kind: "deal_added", actor_kind: "person", actor: "Riley" },
    ]);
  });

  it("gives the three members the shared password and the invited person none", async () => {
    const accounts = await rowsOf(`
      select email, encrypted_password <> ''
        and encrypted_password = extensions.crypt('${DESIGN_PARITY_PASSWORD}', nullif(encrypted_password, '')) as can_sign_in
      from auth.users order by email`);

    expect(accounts).toEqual([
      { email: "grok.bot@example.com", can_sign_in: true },
      { email: "riley.chen@example.com", can_sign_in: true },
      { email: "sam.patel@example.com", can_sign_in: true },
      { email: "sam.rivera@example.com", can_sign_in: false },
    ]);
  });

  it("looks up no logo or avatar on the internet", async () => {
    const images = await rowsOf(`
      select logo as image from public.companies where logo is distinct from '{}'
      union all select avatar from public.contacts where avatar is not null and avatar <> '{}'`);

    expect(images).toEqual([]);
  });

  it("gives each listed company its number of contacts", async () => {
    const companies = await rowsAsRiley(
      "select name, nb_contacts::int as contacts from public.companies_summary where name not like 'Test %' order by name",
    );

    expect(companies).toEqual(
      data.companies.map(({ name, contact_total }) => ({
        name,
        contacts: contact_total,
      })),
    );
  });

  it("stores the current vendor of each provider with its date and recorder", async () => {
    const vendors = await rowsAsRiley(`
      select company.name, company.vendor_arrangement as arrangement, company.vendor_name as vendor,
        company.vendor_type as type, target.name as linked, company.vendor_handles as handles,
        company.vendor_known as known, company.vendor_source as source,
        company.vendor_learned_on::text as learned_on, recorder.first_name as recorder
      from public.companies_summary company
      left join public.companies target on target.id = company.vendor_company_id
      left join public.sales recorder on recorder.id = company.vendor_recorded_by
      where company.vendor_arrangement is not null order by company.name`);

    const nothingElse = {
      linked: null,
      handles: null,
      known: null,
      source: null,
      learned_on: null,
      recorder: null,
    };
    expect(vendors).toEqual([
      {
        name: "Bayline Surgical",
        arrangement: "outside_vendor",
        vendor: "Clearpath RCM",
        type: "rcm_company",
        linked: "Clearpath RCM",
        handles: "Billing and NSA disputes",
        known: null,
        source: "Told us on a call",
        learned_on: "2026-12-15",
        recorder: "Riley",
      },
      {
        name: "Eastfield Anesthesia",
        arrangement: "in_house",
        vendor: null,
        type: null,
        ...nothingElse,
      },
      {
        name: "Harborview Anesthesia",
        arrangement: "outside_vendor",
        vendor: "Northline Billing",
        type: "billing_company",
        ...nothingElse,
      },
      {
        name: "Lakeside Emergency Group",
        arrangement: "outside_vendor",
        vendor: "Clearpath RCM",
        type: "rcm_company",
        linked: "Clearpath RCM",
        handles: "Billing and NSA disputes",
        known: null,
        source: "Named on their website",
        learned_on: "2026-12-11",
        recorder: "Sam",
      },
      {
        name: "Summit Ortho",
        arrangement: "outside_vendor",
        vendor: "Meridian Claims Law",
        type: "law_firm",
        linked: null,
        handles: "NSA disputes",
        known: "Works on contingency. The group says updates are slow.",
        source: "Learned on a call",
        learned_on: "2026-12-17",
        recorder: "Riley",
      },
    ]);
  });

  it("keeps the vendor rules on after seeding", async () => {
    await expect(
      rowsOf(
        "update public.companies set company_type = 'rcm' where name = 'Summit Ortho'",
      ),
    ).rejects.toThrow(/cannot have vendor facts/);
  });

  it("gives each contact the reach shown in the images", async () => {
    const reach = await rowsAsRiley(`
      select contact.first_name, string_agg(distinct channel.scope || ':' || coalesce(channel.denial, 'eligible'), ' ') as reach
      from public.contacts contact
      left join public.contact_outreach_eligibility channel on channel.contact_id = contact.id
      where contact.first_name in ('Lena', 'Owen', 'Aisha', 'Helen')
      group by contact.first_name order by contact.first_name`);

    expect(reach).toEqual([
      { first_name: "Aisha", reach: "direct:contact_restricted" },
      { first_name: "Helen", reach: null },
      { first_name: "Lena", reach: "direct:eligible shared:eligible" },
      { first_name: "Owen", reach: "shared:eligible" },
    ]);
  });

  it("keeps every draft version, author, decision and date of the file", async () => {
    const versions = await rowsAsRiley(`
      select distinct recipient.subject, revision.revision_number as version, author.first_name as author,
        revision.actor_type, revision.prepared_at, decision.decision, decision.reason, decision.decided_at
      from public.crm_outreach_draft_revisions revision
      join public.crm_outreach_draft_recipients recipient on recipient.revision_id = revision.id
      join public.sales author on author.id = revision.actor_sales_id
      left join public.crm_outreach_approval_decisions decision on decision.revision_id = revision.id`);

    const drafts = data.drafts as {
      subject: string;
      versions: {
        version: number;
        prepared_by: string;
        prepared_at: string;
        decision?: { decision: string; at: string; reason?: string };
      }[];
    }[];
    const expected = drafts.flatMap(({ subject, versions }) =>
      versions.map(({ version, prepared_by, prepared_at, decision }) => ({
        subject,
        version,
        author: prepared_by === "grok" ? "Grok" : "Sam",
        actor_type: prepared_by === "grok" ? "agent" : "human",
        prepared_at: new Date(prepared_at),
        decision: decision?.decision ?? null,
        reason: decision?.reason ?? null,
        decided_at: decision ? new Date(decision.at) : null,
      })),
    );
    expect(versions).toHaveLength(expected.length);
    expect(versions).toEqual(expect.arrayContaining(expected));
  });

  it("leaves decisions immutable", async () => {
    await expect(
      rowsOf(
        "update public.crm_outreach_approval_decisions set decided_at = now()",
      ),
    ).rejects.toThrow(/immutable/);
  });

  it("puts only events from the file on top of the activity feed", async () => {
    const activity = await rowsAsRiley(
      "select type from public.activity_log order by date desc limit 3",
    );

    expect(activity).toEqual([
      { type: "contactNote.created" },
      { type: "deal.created" },
      { type: "dealNote.created" },
    ]);
  });

  it("names the totals that changed since the run was seeded", async () => {
    await database.exec("begin; delete from public.deals where stage = 'lost'");

    try {
      await expect(seedDesignParity(connection)).rejects.toThrow(
        "deals is 9, expected 11",
      );
    } finally {
      await database.exec("rollback");
    }
  });
});

it("loads a value once a column of its name exists", async () => {
  const { database, connection } = await openDatabase();
  await database.exec(
    "alter table public.contact_channels add column type text",
  );

  const { skipped } = await seedDesignParity(connection);

  const { rows } = await connection.query(
    "select distinct type from public.contact_channels where type is not null",
  );
  expect(rows).toEqual([{ type: "Work" }]);
  expect(skipped).toEqual([]);
  await database.close();
}, 120_000);
