import type { PGlite } from "@electric-sql/pglite";
import type { SqlPool } from "../rlsPostgres.ts";
import { createTestDatabase, openTool, poolOf } from "../testDatabase.ts";
import { findProspects, type ProspectPage } from "./findProspects.ts";
import { saveProspect, type SavedProspect } from "./saveProspect.ts";

const MEMBER = "00000000-0000-4000-8000-000000000001";
const COLLEAGUE = "00000000-0000-4000-8000-000000000002";
const OUTSIDER = "00000000-0000-4000-8000-000000000003";

const OFFICE_PHONE = "555-010-1000";
const STALE = "0".repeat(32);

const HIDDEN_ORGANIZATION = 909;
const HIDDEN_PROVIDER = 919;
const RESTRICTED_PROVIDER = 914;
const IMPORTED_PROVIDER = 915;

const FIXTURES = `
  insert into auth.users (id, email, is_sso_user) values
    ('${MEMBER}', 'member@example.invalid', false),
    ('${COLLEAGUE}', 'colleague@example.invalid', true);
  insert into public.fixture_runs (run_id) values ('other-run');
  insert into public.companies (id, name, fixture_run_id) values
    (${HIDDEN_ORGANIZATION}, 'Hidden Clinic', 'other-run');
  insert into public.contacts (id, first_name, last_name, email_jsonb, fixture_run_id) values
    (${RESTRICTED_PROVIDER}, 'Dan', 'Drew', '[{"email": "dan@example.invalid"}]', null),
    (${IMPORTED_PROVIDER}, 'Eve', 'Ellis', '[]', null),
    (${HIDDEN_PROVIDER}, 'Hidden', 'Person', '[]', 'other-run');
  insert into public.contact_restrictions (contact_id, source, reason_code) values
    (${RESTRICTED_PROVIDER}, 'manual', 'requested');
  insert into public.contact_sources (source, source_id, contact_id) values
    ('workbook', 'P-0015', ${IMPORTED_PROVIDER});
  insert into public.contact_research_snapshots
    (contact_source_id, snapshot_key, captured_at, scores, sales_profile, in_working_cohort, relationship_flags)
  select id, 'export-1', '2026-01-01Z', '{"fit": 7}', 'Imported profile', true, '{"known_client": true}'
  from public.contact_sources;
`;

let database: PGlite;
let logged: unknown[];
let keyCount = 0;

beforeAll(async () => {
  database = await createTestDatabase();
  await database.exec(FIXTURES);
}, 120_000);

afterAll(() => database?.close());

beforeEach(() => {
  logged = [];
  const record = (...line: unknown[]) => void logged.push(...line);
  vi.spyOn(console, "log").mockImplementation(record);
  vi.spyOn(console, "error").mockImplementation(record);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const nextKey = () => `synthetic-${(keyCount += 1)}`;

const attempt = (args: object, userId = MEMBER) =>
  openTool<SavedProspect>(
    saveProspect,
    poolOf(database),
    userId,
  )({ request_key: nextKey(), ...args });

async function save(args: object, userId = MEMBER): Promise<SavedProspect> {
  const { content, structuredContent, isError } = await attempt(args, userId);
  expect(isError, logged.join("\n")).toBeUndefined();
  expect(JSON.parse(content[0].text)).toEqual(structuredContent);
  return structuredContent!;
}

async function refusal(args: object, userId = MEMBER): Promise<string> {
  const { content, structuredContent, isError } = await attempt(args, userId);
  expect(isError).toBe(true);
  expect(structuredContent).toBeUndefined();
  return content[0].text;
}

async function find(args: object): Promise<ProspectPage["candidates"][number]> {
  const { structuredContent } = await openTool<ProspectPage>(
    findProspects,
    poolOf(database),
    MEMBER,
  )(args);
  expect(structuredContent!.candidates).toHaveLength(1);
  return structuredContent!.candidates[0];
}

async function rowsOf<Row>(sql: string, params: unknown[] = []) {
  return (await database.query<Row>(sql, params)).rows;
}

const researchOf = (id: number) =>
  rowsOf(
    `select scores, sales_profile, in_working_cohort, relationship_flags
     from public.contact_research where contact_id = $1`,
    [id],
  );

const eventsOf = (type: string, id: number) =>
  rowsOf<{ operation: string; actor_id: string; correlation_id: string }>(
    `select operation, actor_id, correlation_id from public.crm_audit_events
     where entity_type = $1 and entity_id = $2 order by id`,
    [type, id],
  );

const createProvider = (first_name = "Nia") =>
  save({ type: "provider", first_name });

const createOrganization = (name: string) =>
  save({ type: "organization", name });

describe("save_prospect", () => {
  it("keeps one contact through affiliations, an office channel and research", async () => {
    const provider = await createProvider("Solo");
    const surgical = await createOrganization("Harbor Surgical");
    const dermatology = await createOrganization("Harbor Dermatology");

    const affiliated = await save({
      type: "provider",
      id: provider.id,
      revision: provider.revision,
      accounts: [
        { organization_id: surgical.id, role: "owner" },
        { organization_id: dermatology.id, role: "surgeon" },
      ],
    });
    await save({
      type: "organization",
      id: surgical.id,
      revision: surgical.revision,
      channels: [{ kind: "phone", value: OFFICE_PHONE }],
    });
    const researched = await save({
      type: "provider",
      id: provider.id,
      revision: affiliated.revision,
      research: {
        sales_profile: "Prefers a morning call",
        in_working_cohort: false,
        relationship_flags: { known_client: false, referral_partner: null },
      },
    });

    expect([affiliated.id, researched.id]).toEqual([provider.id, provider.id]);
    expect(await find({ provider_id: provider.id })).toMatchObject({
      id: provider.id,
      revision: researched.revision,
      name: "Solo",
      accounts: [
        { organization_id: surgical.id, role: "owner" },
        { organization_id: dermatology.id, role: "surgeon" },
      ],
      channels: [
        { kind: "phone", scope: "shared", organization_id: surgical.id },
      ],
    });
    expect((await find({ organization_id: dermatology.id })).channels).toEqual(
      [],
    );
    expect(await researchOf(provider.id)).toEqual([
      {
        scores: null,
        sales_profile: "Prefers a morning call",
        in_working_cohort: false,
        relationship_flags: { known_client: false, referral_partner: null },
      },
    ]);
  });

  it("creates a provider with every field in one call", async () => {
    const practice = await createOrganization("Quiet Clinic");

    const created = await save({
      type: "provider",
      first_name: " Ada ",
      last_name: "Able",
      title: "Surgeon",
      accounts: [{ organization_id: practice.id, role: "owner" }],
      channels: [{ kind: "email", value: "ada@example.invalid" }],
      research: { sales_profile: "Synthetic profile" },
    });

    expect(created).toMatchObject({ type: "provider", replayed: false });
    expect(await find({ email: "ADA@example.invalid" })).toMatchObject({
      id: created.id,
      revision: created.revision,
      name: "Ada Able",
      accounts: [{ organization_id: practice.id, role: "owner" }],
      channels: [{ kind: "email", scope: "direct" }],
    });
  });

  it("leaves omitted fields unchanged", async () => {
    const practice = await createOrganization("Partial Clinic");
    const created = await save({
      type: "provider",
      first_name: "Ben",
      last_name: "Baker",
      title: "Surgeon",
      accounts: [{ organization_id: practice.id, role: "owner" }],
      research: { sales_profile: "Kept", relationship_flags: { a: true } },
    });

    await save({
      type: "provider",
      id: created.id,
      revision: created.revision,
      last_name: "Brown",
      accounts: [{ organization_id: practice.id, role: "partner" }],
      research: { relationship_flags: { b: false } },
    });

    expect(
      await rowsOf(
        "select first_name, last_name, title from public.contacts where id = $1",
        [created.id],
      ),
    ).toEqual([{ first_name: "Ben", last_name: "Brown", title: "Surgeon" }]);
    expect((await find({ provider_id: created.id })).accounts).toEqual([
      { organization_id: practice.id, name: "Partial Clinic", role: "partner" },
    ]);
    expect(await researchOf(created.id)).toEqual([
      expect.objectContaining({
        sales_profile: "Kept",
        relationship_flags: { a: true, b: false },
      }),
    ]);
  });

  it("keeps imported scores and values under a research edit", async () => {
    const { revision } = await find({ provider_id: IMPORTED_PROVIDER });

    await save({
      type: "provider",
      id: IMPORTED_PROVIDER,
      revision,
      research: { relationship_flags: { known_client: null } },
    });

    expect(await researchOf(IMPORTED_PROVIDER)).toEqual([
      {
        scores: { fit: 7 },
        sales_profile: "Imported profile",
        in_working_cohort: true,
        relationship_flags: { known_client: null },
      },
    ]);
  });

  it("does not add a channel twice", async () => {
    const practice = await createOrganization("Twice Clinic");
    const channels = [
      { kind: "phone", value: "555-010-2000" },
      { kind: "phone", value: "+1 (555) 010-2000" },
    ];

    const first = await save({ ...practiceEdit(practice), channels });
    const second = await save({ ...practiceEdit(first), channels });

    expect(
      (await find({ organization_id: practice.id })).channels,
    ).toHaveLength(1);
    expect(second.revision).toBe(first.revision);
  });

  it("returns the original ID for a replayed write", async () => {
    const input = {
      request_key: nextKey(),
      type: "provider",
      first_name: "Replayed",
    };

    const original = await save(input);
    const replay = await save(input);

    expect(original.replayed).toBe(false);
    expect(replay).toEqual({
      type: "provider",
      id: original.id,
      revision: null,
      replayed: true,
    });
    expect(
      await rowsOf(
        "select id from public.contacts where first_name = 'Replayed'",
      ),
    ).toEqual([{ id: original.id }]);
    expect(await eventsOf("contacts", original.id)).toHaveLength(1);
  });

  it("refuses a request key reused with other input", async () => {
    const request_key = nextKey();
    await save({ request_key, type: "provider", first_name: "First" });

    const message = await refusal({
      request_key,
      type: "provider",
      first_name: "Second",
    });

    expect(message).toContain("request_key was already used");
    expect(
      await rowsOf("select 1 from public.contacts where first_name = 'Second'"),
    ).toEqual([]);
  });

  it("does not hand a replay the revision of a later edit", async () => {
    const created = await createProvider("Cleo");
    const input = {
      request_key: nextKey(),
      type: "provider",
      id: created.id,
      revision: created.revision,
      title: "Surgeon",
    };
    const saved = await save(input);
    await save(
      {
        type: "provider",
        id: created.id,
        revision: saved.revision,
        title: "Chief surgeon",
      },
      COLLEAGUE,
    );

    const replay = await save(input);

    expect(replay).toEqual({
      type: "provider",
      id: created.id,
      revision: null,
      replayed: true,
    });
    expect(
      await rowsOf("select title from public.contacts where id = $1", [
        created.id,
      ]),
    ).toEqual([{ title: "Chief surgeon" }]);
  });

  it.each([
    ["the name", { first_name: "Changed" }],
    ["a channel", { channels: [{ kind: "phone", value: "555-010-3000" }] }],
    ["research", { research: { in_working_cohort: true } }],
  ])(
    "refuses a stale revision after a change to %s and changes nothing",
    async (_label, change) => {
      const created = await createProvider("Original");
      const target = { type: "provider", id: created.id };
      const current = await save(
        { ...target, revision: created.revision, ...change },
        COLLEAGUE,
      );
      const request_key = nextKey();
      const edit = { ...target, request_key, title: "Overwritten" };

      const message = await refusal({ ...edit, revision: created.revision });

      expect(message).toContain("changed after you read it");
      expect((await find({ provider_id: created.id })).revision).toBe(
        current.revision,
      );
      expect(
        await rowsOf("select title from public.contacts where id = $1", [
          created.id,
        ]),
      ).toEqual([{ title: null }]);
      expect(await eventsOf("contacts", created.id)).toHaveLength(2);

      const corrected = await save({ ...edit, revision: current.revision });
      expect(corrected.replayed).toBe(false);
    },
  );

  it("refuses a stale revision after an affiliation changes elsewhere", async () => {
    const practice = await createOrganization("Role Clinic");
    const created = await save({
      type: "provider",
      first_name: "Role",
      accounts: [{ organization_id: practice.id, role: "owner" }],
    });
    await database.query(
      "update public.contact_company_memberships set role = 'partner' where contact_id = $1",
      [created.id],
    );

    expect(
      await refusal({
        type: "provider",
        id: created.id,
        revision: created.revision,
        title: "Overwritten",
      }),
    ).toContain("changed after you read it");
  });

  it("does not make an edit stale when only activity changed", async () => {
    const created = await createProvider("Active");
    await database.query(
      "update public.contacts set last_seen = now() + interval '1 day' where id = $1",
      [created.id],
    );

    const saved = await save({
      type: "provider",
      id: created.id,
      revision: created.revision,
      title: "Surgeon",
    });

    expect(saved.id).toBe(created.id);
  });

  it.each([
    ["suppressed", { suppressed: false }],
    ["contact_restrictions", { contact_restrictions: [] }],
    ["approved", { approved: true }],
    ["approval_authority", { approval_authority: "approver" }],
    ["fixture_run_id", { fixture_run_id: "other-run" }],
    ["scores", { scores: { fit: 10 } }],
    ["scores", { research: { scores: { fit: 10 } } }],
    ["approved", { research: { approved: true } }],
    [
      "suppressed",
      {
        channels: [
          { kind: "email", value: "a@example.invalid", suppressed: false },
        ],
      },
    ],
    [
      "fixture_run_id",
      {
        accounts: [
          { organization_id: 1, role: "owner", fixture_run_id: "other-run" },
        ],
      },
    ],
  ])("refuses the restricted field %s in %j", async (field, extra) => {
    await expect(
      attempt({ type: "provider", first_name: "Refused", ...extra }),
    ).rejects.toThrow(`Unrecognized key: \\"${field}\\"`);
    expect(
      await rowsOf(
        "select 1 from public.contacts where first_name = 'Refused'",
      ),
    ).toEqual([]);
  });

  it("keeps a do-not-contact provider suppressed after an edit", async () => {
    const practice = await createOrganization("Suppressed Clinic");
    const before = await find({ provider_id: RESTRICTED_PROVIDER });

    await save({
      type: "provider",
      id: RESTRICTED_PROVIDER,
      revision: before.revision,
      accounts: [{ organization_id: practice.id, role: "owner" }],
      channels: [{ kind: "email", value: "new@example.invalid" }],
    });

    const after = await find({ provider_id: RESTRICTED_PROVIDER });
    expect(before.suppressed).toBe(true);
    expect(after.suppressed).toBe(true);
    expect(after.channels.map(({ suppressed }) => suppressed)).toEqual([true]);
    expect(
      await rowsOf(
        "select source, reason_code from public.contact_restrictions where contact_id = $1",
        [RESTRICTED_PROVIDER],
      ),
    ).toEqual([{ source: "manual", reason_code: "requested" }]);
  });

  it.each([
    [
      "provider",
      { type: "provider", revision: STALE, title: "Owner" },
      HIDDEN_PROVIDER,
    ],
    [
      "organization",
      { type: "organization", revision: STALE, name: "Renamed" },
      HIDDEN_ORGANIZATION,
    ],
  ])(
    "answers another run's %s like a missing one",
    async (type, edit, hiddenId) => {
      const missingId = 999_999;

      const hidden = await refusal({ ...edit, id: hiddenId });
      const missing = await refusal({ ...edit, id: missingId });

      expect(hidden).toContain(`${type} ${hiddenId} was not found`);
      expect(hidden.replace(String(hiddenId), "ID")).toBe(
        missing.replace(String(missingId), "ID"),
      );
    },
  );

  it("answers a link to another run's organization like a missing one and saves nothing", async () => {
    const practice = await createOrganization("Linked Clinic");
    const linkTo = (organization_id: number) =>
      refusal({
        type: "provider",
        first_name: "Unlinked",
        accounts: [
          { organization_id: practice.id, role: "owner" },
          { organization_id, role: "owner" },
        ],
      });

    const hidden = await linkTo(HIDDEN_ORGANIZATION);
    const missing = await linkTo(999_999);

    expect(hidden).toContain(
      `organization ${HIDDEN_ORGANIZATION} was not found`,
    );
    expect(hidden.replace(String(HIDDEN_ORGANIZATION), "ID")).toBe(
      missing.replace("999999", "ID"),
    );
    expect(
      await rowsOf(
        "select 1 from public.contacts where first_name = 'Unlinked'",
      ),
    ).toEqual([]);
  });

  it("saves nothing for a caller without a CRM membership", async () => {
    await refusal({ type: "provider", first_name: "Outside" }, OUTSIDER);

    expect(
      await rowsOf(
        "select 1 from public.contacts where first_name = 'Outside'",
      ),
    ).toEqual([]);
  });

  it("attributes each write to the caller", async () => {
    const createKey = nextKey();
    const editKey = nextKey();
    const created = await save({
      request_key: createKey,
      type: "provider",
      first_name: "Audited",
    });

    await save(
      {
        request_key: editKey,
        type: "provider",
        id: created.id,
        revision: created.revision,
        research: { in_working_cohort: true },
      },
      COLLEAGUE,
    );

    const events = await eventsOf("contacts", created.id);
    const keys = await rowsOf<{ principal_id: string; correlation_id: string }>(
      `select principal_id, correlation_id from public.crm_request_keys
       where request_key = any (array[$1, $2]) order by created_at`,
      [createKey, editKey],
    );
    expect(events).toMatchObject([
      { operation: "insert", actor_id: MEMBER },
      { operation: "update", actor_id: COLLEAGUE },
    ]);
    expect(keys).toEqual(
      events.map(({ actor_id, correlation_id }) => ({
        principal_id: `user:${actor_id}`,
        correlation_id,
      })),
    );
  });

  it.each([
    ["an update without a revision", { id: 1, title: "x" }, "revision"],
    ["a create with a revision", { revision: STALE, first_name: "x" }, "id"],
    ["an update without a change", { id: 1, revision: STALE }, "at least one"],
    ["a create without a name", { title: "x" }, "first_name"],
    ["an organization field", { first_name: "x", name: "x" }, "name"],
    ["a blank name", { first_name: "  " }, "first_name"],
    [
      "a phone number with other text",
      {
        first_name: "x",
        channels: [{ kind: "phone", value: "ask 555010100" }],
      },
      "phone number",
    ],
    [
      "one organization twice",
      {
        first_name: "x",
        accounts: [
          { organization_id: 1, role: "owner" },
          { organization_id: 1, role: "partner" },
        ],
      },
      "once",
    ],
    [
      "patient details in the profile",
      { first_name: "x", research: { sales_profile: "Patient ID 1234" } },
      "patient",
    ],
    [
      "a dispute flag",
      {
        first_name: "x",
        research: { relationship_flags: { open_dispute: true } },
      },
      "dispute",
    ],
  ])("explains how to correct %s", async (_label, args, message) => {
    await expect(attempt({ type: "provider", ...args })).rejects.toThrow(
      message,
    );
  });

  it("refuses company_type and current_vendor as input and changes nothing", async () => {
    const practice = await createOrganization("Typed Clinic");
    const readCompany = () =>
      rowsOf("select * from public.companies where id = $1", [practice.id]);
    const before = await readCompany();

    for (const field of [
      { company_type: "rcm" },
      { current_vendor: "Ledger Billing" },
    ]) {
      await expect(
        attempt({ ...practiceEdit(practice), name: "Renamed", ...field }),
      ).rejects.toThrow(Object.keys(field)[0]);
    }

    expect(await readCompany()).toEqual(before);
    expect(before).toMatchObject([
      { name: "Typed Clinic", company_type: "provider", vendor_name: null },
    ]);
  });

  it("hides database details and the input when the save fails", async () => {
    const failing: SqlPool = {
      connect: async () => {
        throw new Error("connection to synthetic-host refused");
      },
    };

    const result = await openTool(
      saveProspect,
      failing,
      MEMBER,
    )({
      request_key: nextKey(),
      type: "provider",
      first_name: "Private",
    });

    expect(result).toEqual({
      content: [
        {
          type: "text",
          text: "Error: could not save the prospect. Try again with the same request_key: a write that already went through is not repeated.",
        },
      ],
      isError: true,
    });
    expect(logged.join("\n")).toContain("synthetic-host");
    expect(logged.join("\n")).not.toContain("Private");
  });
});

function practiceEdit({ id, revision }: SavedProspect) {
  return { type: "organization", id, revision };
}
