import * as fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { PGliteInterface } from "@electric-sql/pglite";
import Papa from "papaparse";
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
import { previewImport } from "./preview.ts";
import {
  convertProviderExports,
  PROVIDER_EXPORT_MAPPING,
} from "./providerExports.ts";

const SCOPE = { source: "workbook", fixtureRunId: null };
const EMAIL = "group@example.com";
const PHONE = "5555550103";
const PRACTICE = {
  facility_name: "Fixture Surgical Group",
  city: "Testville",
  state: "MA",
};
const CEDAR = {
  prospect_id: "SYN-P03",
  provider_name: "Synthetic Cedar",
  ...PRACTICE,
  email: EMAIL,
  phone: PHONE,
};
const DOGWOOD = {
  prospect_id: "SYN-P04",
  provider_name: "Synthetic Dogwood",
  ...PRACTICE,
};
const ALDER = {
  prospect_id: "SYN-P01",
  provider_name: "Synthetic Alder",
  facility_name: "Fixture Solo Clinic",
  city: "Testville",
  state: "MA",
};
const UNREVIEWED_FIRM = "Synthetic";
const REVIEWED_FIRM = "Synthetic Partners";

/** The contact 903 is the one whose two channels main closes in each case. */
const CASES: {
  name: string;
  seed: string;
  prospects: Record<string, string>[];
  linkedId: string;
  suppressed: number;
}[] = [
  {
    name: "a colleague whose channels a Yes closes",
    seed: `
      insert into public.contacts (id, first_name, last_name, email_jsonb, phone_jsonb, avatar) values
        (903, 'Synthetic', 'Birch', '[{"email": "${EMAIL}", "type": "Work"}]', '[{"number": "${PHONE}", "type": "Work"}]', '{}');`,
    prospects: [CEDAR, { ...DOGWOOD, do_not_contact: "Yes" }],
    linkedId: "SYN-P03",
    suppressed: 1,
  },
  {
    name: "a contact that only the CRM restricts",
    seed: `
      insert into public.companies (id, name, city, state_abbr, logo) values
        (901, 'Fixture Surgical Group', 'Testville', 'MA', '{}');
      insert into public.contacts (id, first_name, last_name, company_id, avatar) values
        (903, 'Synthetic', 'Cedar', 901, '{}'),
        (904, 'Synthetic', 'Dogwood', null, '{}');
      insert into public.contact_sources (source, source_id, contact_id) values
        ('workbook', 'SYN-P03', 903), ('workbook', 'SYN-P04', 904);
      insert into public.contact_restrictions (contact_id, source, reason_code) values
        (904, 'manual', 'requested');`,
    prospects: [CEDAR, DOGWOOD],
    linkedId: "SYN-P04",
    suppressed: 0,
  },
  {
    name: "a contact that only the CRM restricts, at a practice nobody else in the export has",
    seed: `
      insert into public.companies (id, name, city, state_abbr, logo) values
        (901, 'Fixture Surgical Group', 'Testville', 'MA', '{}');
      insert into public.contacts (id, first_name, last_name, company_id, avatar) values
        (903, 'Synthetic', 'Cedar', 901, '{}'),
        (904, 'Synthetic', 'Dogwood', null, '{}');
      insert into public.contact_channels (company_id, kind, value) values
        (901, 'email', '${EMAIL}'), (901, 'phone', '${PHONE}');
      insert into public.contact_sources (source, source_id, contact_id) values
        ('workbook', 'SYN-P04', 904);
      insert into public.contact_restrictions (contact_id, source, reason_code) values
        (904, 'manual', 'requested');`,
    prospects: [ALDER, DOGWOOD],
    linkedId: "SYN-P04",
    suppressed: 0,
  },
];

describe("an import without a prospect that validation holds", () => {
  let template: PGliteInterface;
  let database: PGliteInterface;
  let root: string;

  beforeAll(async () => {
    template = await createTestDatabase();
  }, 60_000);

  afterAll(() => template.close());

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(tmpdir(), "held-protection-"));
    database = await template.clone();
  }, 30_000);

  afterEach(async () => {
    await database.close();
    fs.rmSync(root, { recursive: true });
  });

  const convertRecords = (
    records: Partial<
      Record<
        keyof typeof PROVIDER_EXPORT_MAPPING.files,
        Record<string, string>[]
      >
    >,
  ) => {
    for (const [key, { filename, columns }] of Object.entries(
      PROVIDER_EXPORT_MAPPING.files,
    )) {
      const fields = columns.map(({ header }) => header);
      const data = records[key as keyof typeof records] ?? [];
      const rows = data.map((record) =>
        fields.map((field) => record[field] ?? ""),
      );
      fs.writeFileSync(
        path.join(root, filename),
        Papa.unparse([fields, ...rows]),
      );
    }
    return convertProviderExports({
      inputDir: root,
      outputDir: path.join(root, "out"),
    });
  };

  const applyOutputs = async (suppressed: number) => {
    const input = {
      paths: {
        master: path.join(root, "out/master.csv"),
        working: path.join(root, "out/working.csv"),
      },
      expected: { prospects: 2, working: 0, suppressed, missingNpi: 2 },
      connection: database,
      scope: SCOPE,
    };
    const { decisionDigest } = await previewImport(input);
    await database.exec("set role service_role");
    try {
      return await applyImport({
        ...input,
        approval: {
          inputDigest: digestExports(input.paths),
          decisionDigest,
          approvedBy: "operator-1",
        },
      });
    } finally {
      await database.exec("reset role");
    }
  };

  const countRows = async () => {
    const { rows } = await database.query(`
      select
        (select count(*)::int from public.crm_import_batches) as batches,
        (select count(*)::int from public.contact_outreach_eligibility
         where contact_id = 903) as channels,
        (select count(*)::int from public.contact_outreach_eligibility
         where contact_id = 903 and is_eligible) as eligible`);
    return rows[0];
  };

  it.each(CASES)(
    "writes nothing if it lacks $name",
    async ({ seed, prospects, linkedId, suppressed }) => {
      await database.exec(seed);
      const before = await countRows();

      const { held } = convertRecords({
        prospects,
        firmLinks: [
          {
            prospect_id: linkedId,
            firm_name: UNREVIEWED_FIRM,
            relationship_type: "RCM",
          },
        ],
      });

      expect(held.map(({ codes }) => codes).toSorted()).toEqual([
        ["held_suppression"],
        ["unreviewed_text"],
      ]);
      await expect(applyOutputs(suppressed)).rejects.toMatchObject({
        code: "no_accepted_rows",
      });
      expect(await countRows()).toEqual(before);
    },
  );

  it.each(CASES)(
    "closes both channels once the firm of $name is corrected",
    async ({ seed, prospects, linkedId, suppressed }) => {
      await database.exec(seed);

      const { held } = convertRecords({
        prospects,
        firmLinks: [
          {
            prospect_id: linkedId,
            firm_name: REVIEWED_FIRM,
            relationship_type: "RCM",
          },
        ],
      });
      await applyOutputs(suppressed);

      expect(held).toEqual([]);
      expect(await countRows()).toEqual({
        batches: 1,
        channels: 2,
        eligible: 0,
      });
    },
  );

  const [, , { seed: massachusettsSeed }] = CASES;
  const idahoSeed = massachusettsSeed.replaceAll("'MA'", "'ID'");
  const CIRCLED_ID = "\u24be\u24b9";

  it("writes nothing if the state that links a restricted contact has circled letters", async () => {
    await database.exec(idahoSeed);
    const before = await countRows();

    const { held } = convertRecords({
      prospects: [ALDER, { ...DOGWOOD, state: CIRCLED_ID }],
    });

    expect(held).toEqual([
      { file: "prospects", row: 2, codes: ["held_suppression"] },
      { file: "prospects", row: 3, codes: ["unreviewed_text"] },
    ]);
    await expect(applyOutputs(0)).rejects.toMatchObject({
      code: "no_accepted_rows",
    });
    expect(await countRows()).toEqual(before);
  });

  it("closes both channels if that state is plain ID", async () => {
    await database.exec(idahoSeed);

    const { held } = convertRecords({
      prospects: [ALDER, { ...DOGWOOD, state: "ID" }],
    });
    await applyOutputs(0);

    expect(held).toEqual([]);
    expect(await countRows()).toEqual({ batches: 1, channels: 2, eligible: 0 });
  });
});
