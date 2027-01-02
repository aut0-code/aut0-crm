import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { PGliteInterface } from "@electric-sql/pglite";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { createTestDatabase } from "../../supabase/functions/mcp/testDatabase.ts";
import { applyImport, digestExports } from "./apply.ts";
import { findEligibilityMismatches } from "./eligibility.ts";
import fixture from "./fixtures/synthetic.json" with { type: "json" };
import { parseExports } from "./parse.ts";
import { type Connection, previewImport } from "./preview.ts";

const SCOPE = { source: "workbook", fixtureRunId: null };
const EXPECTED = { prospects: 6, working: 4, suppressed: 2, missingNpi: 2 };
const NPI = "0000000101";
const DO_NOT_CONTACT = { "Do Not Contact": "Yes" };

let template: PGliteInterface;
let database: PGliteInterface;
let dir: string;

beforeAll(async () => {
  template = await createTestDatabase();
}, 60_000);

afterAll(() => template.close());

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "import-quarantine-"));
  database = await template.clone();
}, 30_000);

afterEach(async () => {
  rmSync(dir, { recursive: true });
  await database.close();
});

const queryAll = async (sql: string) =>
  (await database.query<Record<string, unknown>>(sql)).rows;

const addIdentifier = (id: number, npi: string) =>
  database.exec(`
    insert into public.contact_identifiers (contact_id, type, value) values (${id}, 'npi', '${npi}')`);

const addContact = async (id: number, npi?: string, fixtureRunId?: string) => {
  await database.exec(`
    insert into public.contacts (id, first_name, last_name, avatar, fixture_run_id)
    values (${id}, 'Known', 'Contact', '{}', ${fixtureRunId ? `'${fixtureRunId}'` : "null"})`);
  if (npi) await addIdentifier(id, npi);
};

const bindSource = (id: number, sourceId: string) =>
  database.exec(`
    insert into public.contact_sources (source, source_id, contact_id) values ('workbook', '${sourceId}', ${id})`);

const restrictContact = (id: number) =>
  database.exec(`
    insert into public.contact_restrictions (contact_id, source, reason_code)
    values (${id}, 'manual', 'requested')`);

describe("stale import batch (#305 f-4)", () => {
  const writeSheet = (sheet: "master" | "working", rows: string[][]) => {
    const file = path.join(dir, `${sheet}.csv`);
    writeFileSync(file, rows.map((cells) => cells.join(",")).join("\n"));
    return file;
  };

  const editRow = (row: string[], cells: Record<string, string> = {}) =>
    Object.entries(cells).reduce(
      (edited, [column, value]) =>
        edited.with(fixture.master[0].indexOf(column), value),
      row,
    );

  const captureUnsentBatch = async (
    edits: Record<string, Record<string, string>> = {},
  ) => {
    const paths = {
      master: writeSheet(
        "master",
        fixture.master.map((row) => editRow(row, edits[row[0]])),
      ),
      working: writeSheet("working", fixture.working),
    };
    const reviewed = { paths, expected: EXPECTED, scope: SCOPE };
    const { decisionDigest } = await previewImport({
      ...reviewed,
      connection: database,
    });
    let batch: unknown;
    const connection: Connection = {
      query: (sql, params) => {
        if (!sql.includes("apply_import_batch")) {
          return database.query(sql, params);
        }
        batch = params?.[0];
        return Promise.reject(new Error("Prepared only"));
      },
    };
    const approval = {
      inputDigest: digestExports(paths),
      decisionDigest,
      approvedBy: "operator-1",
    };
    await expect(
      applyImport({ ...reviewed, approval, connection }),
    ).rejects.toThrow("Prepared only");
    return batch;
  };

  const applyBatch = async (batch: unknown) => {
    await database.exec("set role service_role");
    try {
      const { rows } = await database.query<{ replayed: boolean }>(
        "select replayed from public.apply_import_batch($1::jsonb)",
        [batch],
      );
      return rows[0];
    } finally {
      await database.exec("reset role");
    }
  };

  const readRow = () =>
    queryAll(`
      select sheet, outcome, contact_source_id from public.crm_import_batch_rows
      where source_id = 'SYN-0001' order by sheet`);

  const QUARANTINED = ["master", "working"].map((sheet) => ({
    sheet,
    outcome: "quarantined",
    contact_source_id: null,
  }));

  const readWrites = async () => {
    const [writes] = await queryAll(`
      select
        (select jsonb_agg(contact_id) from public.contact_identifiers where value = '${NPI}') as holders,
        (select count(*)::int from public.contacts where last_name = 'Alder') as contacts,
        (select count(*)::int from public.contact_sources where source_id = 'SYN-0001') as sources,
        (select count(*)::int from public.contact_research where source_id = 'SYN-0001') as snapshots,
        (select count(*)::int from public.crm_activity_events) as touches,
        (select count(*)::int from public.contact_channels where value = 'alder@example.com') as channels,
        (select count(*)::int from public.contact_company_memberships where contact_id = 901) as memberships`);
    return writes;
  };

  const NOTHING_FROM_THE_ROW = {
    holders: [901],
    contacts: 0,
    sources: 0,
    snapshots: 0,
    touches: 0,
    channels: 0,
    memberships: 0,
  };

  const listRestrictions = () =>
    queryAll(`
      select contact_id, source, reason_code from public.contact_restrictions
      order by contact_id`);

  it("quarantines a new prospect whose NPI a restricted contact gained since", async () => {
    const batch = await captureUnsentBatch();
    await addContact(901, NPI);
    await restrictContact(901);

    await applyBatch(batch);

    expect(await readWrites()).toEqual(NOTHING_FROM_THE_ROW);
    expect(
      await queryAll(`
        select value from public.contact_outreach_eligibility
        where is_eligible and scope = 'direct' order by 1`),
    ).toEqual([{ value: "cedar@example.com" }]);
    expect(await readRow()).toEqual(QUARANTINED);
    expect(await listRestrictions()).toEqual([
      { contact_id: 901, source: "manual", reason_code: "requested" },
    ]);
    expect(
      await queryAll(`
        select source_id, outcome from public.crm_import_batch_rows
        where sheet = 'master' and source_id <> 'SYN-0001' order by 1`),
    ).toEqual(
      ["SYN-0002", "SYN-0003", "SYN-0005"].map((source_id) => ({
        source_id,
        outcome: "created",
      })),
    );
  });

  it("restricts the matched contact and the new NPI holder when the row says do not contact", async () => {
    await addContact(901, NPI);
    const batch = await captureUnsentBatch({ "SYN-0001": DO_NOT_CONTACT });
    await addContact(902, NPI);

    await applyBatch(batch);

    expect(await readRow()).toEqual(QUARANTINED);
    expect(await readWrites()).toEqual({
      ...NOTHING_FROM_THE_ROW,
      holders: [901, 902],
    });
    expect(await listRestrictions()).toEqual(
      [901, 902].map((contact_id) => ({
        contact_id,
        source: "import",
        reason_code: "source_flag",
      })),
    );
  });

  it.each([
    [
      "gained another NPI",
      "insert into public.contact_identifiers (contact_id, type, value) values (901, 'npi', '0000000199')",
    ],
    [
      "was bound to another source row",
      "insert into public.contact_sources (source, source_id, contact_id) values ('workbook', 'SYN-0999', 901)",
    ],
  ])("quarantines a row whose matched contact %s since", async (_, crmEdit) => {
    await addContact(901, NPI);
    const batch = await captureUnsentBatch();
    await database.exec(crmEdit);

    await applyBatch(batch);

    expect(await readRow()).toEqual(QUARANTINED);
    expect(await readWrites()).toEqual(NOTHING_FROM_THE_ROW);
  });

  it("ignores an NPI holder in another fixture scope", async () => {
    const batch = await captureUnsentBatch();
    await database.exec(
      "insert into public.fixture_runs (run_id) values ('other-run')",
    );
    await addContact(901, NPI, "other-run");

    await applyBatch(batch);

    expect(await readRow()).toMatchObject([
      { sheet: "master", outcome: "created" },
      { sheet: "working", outcome: "created" },
    ]);
  });

  it("writes nothing when a batch with a quarantined row is applied again", async () => {
    const batch = await captureUnsentBatch({ "SYN-0001": DO_NOT_CONTACT });
    await addContact(901, NPI);
    const readAll = async () => [
      await readRow(),
      await readWrites(),
      await listRestrictions(),
      await queryAll(`
        select
          (select count(*)::int from public.contacts) as contacts,
          (select count(*)::int from public.crm_import_batch_rows) as rows,
          (select count(*)::int from public.crm_audit_events) as audits`),
    ];

    const first = await applyBatch(batch);
    const stored = await readAll();
    const second = await applyBatch(batch);

    expect([first, second]).toEqual([{ replayed: false }, { replayed: true }]);
    expect(stored[0]).toEqual(QUARANTINED);
    expect(await readAll()).toEqual(stored);
  });

  describe("channels that a colleague shares with the quarantined row", () => {
    const SAME_DIRECT_EMAIL = {
      "SYN-0002": { "Direct Email": "alder@example.com" },
    };

    const readColleague = () =>
      queryAll(`
        select scope, value, is_eligible
        from public.contact_outreach_eligibility
        join public.contact_sources using (contact_id)
        where source_id = 'SYN-0002' order by scope, value`);

    const channelsWith = (isEligible: boolean) =>
      [
        ["direct", "alder@example.com"],
        ["shared", "5550100"],
        ["shared", "office@example.com"],
      ].map(([scope, value]) => ({ scope, value, is_eligible: isEligible }));

    const listMismatches = async () => {
      const [{ id }] = await queryAll(
        "select id::text from public.crm_import_batches",
      );
      const { master } = parseExports({
        master: path.join(dir, "master.csv"),
        working: path.join(dir, "working.csv"),
      });
      const rows = master
        .filter(({ values }) =>
          ["SYN-0001", "SYN-0002"].includes(values.sourceId ?? ""),
        )
        .map(({ values }) => ({
          sourceId: values.sourceId!,
          practice: "group",
          values,
        }));
      return [
        ...(await findEligibilityMismatches(database, id as string, rows)),
      ];
    };

    it.each([
      {
        reason: "the row says do not contact",
        prepare: () =>
          captureUnsentBatch({
            ...SAME_DIRECT_EMAIL,
            "SYN-0001": DO_NOT_CONTACT,
          }),
        change: () => addContact(901, NPI),
      },
      {
        reason: "its matched contact is restricted",
        prepare: async () => {
          await addContact(901, NPI);
          return captureUnsentBatch(SAME_DIRECT_EMAIL);
        },
        change: async () => {
          await addContact(902, NPI);
          await restrictContact(901);
        },
      },
      {
        reason: "the new NPI holder is restricted",
        prepare: () => captureUnsentBatch(SAME_DIRECT_EMAIL),
        change: async () => {
          await addContact(901, NPI);
          await restrictContact(901);
        },
      },
    ])(
      "stay denied after an apply and a replay when $reason",
      async ({ prepare, change }) => {
        const batch = await prepare();
        await change();

        await applyBatch(batch);
        const applied = await readColleague();
        await applyBatch(batch);

        expect(await readRow()).toEqual(QUARANTINED);
        expect(applied).toEqual(channelsWith(false));
        expect(await readColleague()).toEqual(channelsWith(false));
        expect(await listMismatches()).toEqual(["SYN-0001"]);
      },
    );

    describe.each([
      { order: "before", arrange: (prospects: unknown[]) => prospects },
      {
        order: "after",
        arrange: (prospects: unknown[]) => prospects.toReversed(),
      },
    ])("with the row $order the restricting row", ({ arrange }) => {
      it.each([
        {
          reason: "the restricting row matches the same contact",
          bindings: { "SYN-0001": 901, "SYN-0003": 901 },
          change: () => addContact(902, NPI),
          outcomes: ["quarantined", "created", "matched"],
        },
        {
          reason: "the restricting row matches the new NPI holder",
          bindings: { "SYN-0003": 902 },
          change: () => addIdentifier(902, NPI),
          outcomes: ["quarantined", "created", "matched"],
        },
        {
          reason: "the restricting row is quarantined too",
          bindings: { "SYN-0001": 901, "SYN-0003": 901 },
          change: async () => {
            await addContact(902, NPI);
            await database.exec(
              "delete from public.contact_sources where source_id = 'SYN-0003'",
            );
          },
          outcomes: ["quarantined", "created", "quarantined"],
        },
      ])(
        "stay denied after an apply and a replay when $reason",
        async ({ bindings, change, outcomes }) => {
          for (const id of new Set(Object.values(bindings))) {
            await addContact(id);
          }
          for (const [sourceId, id] of Object.entries(bindings)) {
            await bindSource(id, sourceId);
          }
          const prepared = JSON.parse(
            (await captureUnsentBatch({
              ...SAME_DIRECT_EMAIL,
              "SYN-0003": DO_NOT_CONTACT,
            })) as string,
          );
          const batch = JSON.stringify({
            ...prepared,
            prospects: arrange(prepared.prospects),
          });
          await change();

          await applyBatch(batch);
          const applied = await readColleague();
          await applyBatch(batch);

          expect(
            await queryAll(`
              select outcome from public.crm_import_batch_rows
              where sheet = 'master' and source_id <= 'SYN-0003' order by source_id`),
          ).toEqual(outcomes.map((outcome) => ({ outcome })));
          expect(applied).toEqual(channelsWith(false));
          expect(await readColleague()).toEqual(channelsWith(false));
          expect(await listMismatches()).toEqual(["SYN-0001"]);
        },
      );
    });

    it("stay eligible when nothing restricts the row", async () => {
      const batch = await captureUnsentBatch(SAME_DIRECT_EMAIL);
      await addContact(901, NPI);

      await applyBatch(batch);

      expect(await readRow()).toEqual(QUARANTINED);
      expect(await readColleague()).toEqual(channelsWith(true));
    });
  });

  it("refuses a restricted row whose channel cannot be denied", async () => {
    const batch = JSON.parse(
      (await captureUnsentBatch({ "SYN-0001": DO_NOT_CONTACT })) as string,
    );
    const [first, ...others] = batch.prospects;
    await addContact(901, NPI);

    const unusable = {
      ...batch,
      prospects: [
        { ...first, channels: [{ kind: "email", value: "unknown" }] },
        ...others,
      ],
    };

    await expect(applyBatch(JSON.stringify(unusable))).rejects.toMatchObject({
      code: "23514",
      detail: "prospect 1",
    });
  });
});
