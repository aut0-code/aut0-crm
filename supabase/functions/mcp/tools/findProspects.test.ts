import type { PGlite } from "@electric-sql/pglite";
import type { SqlPool } from "../rlsPostgres.ts";
import {
  createTestDatabase,
  openTool as openRegisteredTool,
  poolOf,
} from "../testDatabase.ts";
import { findProspects, type ProspectPage } from "./findProspects.ts";

const MEMBER = "00000000-0000-4000-8000-000000000001";
const OUTSIDER = "00000000-0000-4000-8000-000000000002";

const OFFICE_PHONE = "555-010-1000";
const HIDDEN_PHONE = "555-010-1999";
const REVISION = /^[0-9a-f]{32}$/;

// Records named Hidden belong to another fixture run, so RLS keeps them from MEMBER.
const FIXTURES = `
  insert into auth.users (id, email) values ('${MEMBER}', 'member@example.invalid');
  insert into public.fixture_runs (run_id) values ('other-run');

  insert into public.companies (id, name, phone_number, fixture_run_id) values
    (1, 'Harbor Surgical', '${OFFICE_PHONE}', null),
    (2, 'Harbor Dermatology', '555-010-2000', null),
    (3, 'Ledger Billing', '555-010-3000', null),
    (4, 'Quiet Clinic', '555-010-4000', null),
    (9, 'Harbor Hidden', '${OFFICE_PHONE}', 'other-run');

  insert into public.companies (id, name, vendor_arrangement, vendor_name) values
    (5, 'Vendor Clinic', 'outside_vendor', 'Ledger Billing');

  insert into public.contacts
    (id, first_name, last_name, company_id, email_jsonb, phone_jsonb, fixture_run_id)
  values
    (11, 'Ada', 'Able', 1, '[{"email": "Ada@example.invalid"}]', '[{"number": "+1 (555) 010-0011"}]', null),
    (12, 'Ben', 'Baker', 1, '[]', '[]', null),
    (13, 'Cleo', 'Clark', 2, '[]', '[{"number": "555-010-0013"}]', null),
    (14, 'Dan', 'Drew', 4, '[{"email": "dan@example.invalid"}]', '[]', null),
    (15, 'Eve', 'Ellis', null, '[]', '[]', null),
    (16, 'Fay', 'Ford', null, '[{"email": "team@example.invalid"}]', '[{"number": "555-010-0077"}]', null),
    (17, 'Gus', 'Gray', null, '[{"email": "team@example.invalid"}]', '[{"number": "555-010-0077"}]', null),
    (18, 'Hal', 'Hart', null, '[{"email": "dan@example.invalid"}]', '[]', null),
    (20, 'Ivy', 'Irwin', null, '[{"email": "dan@example.invalid"}]', '[{"number": "555-010-0020"}]', null),
    (19, 'Hidden', 'Person', 9, '[{"email": "ada@example.invalid"}]', '[{"number": "${HIDDEN_PHONE}"}]', 'other-run');
  update public.contacts set phone_jsonb = '[]' where id = 16;

  insert into public.contact_company_memberships (contact_id, company_id, role) values
    (11, 1, 'owner'),
    (13, 1, 'surgeon'),
    (19, 9, 'owner');
  insert into public.rcm_practice_links (rcm_company_id, practice_company_id) values (3, 1), (3, 2);

  insert into public.contact_sources (source, source_id, contact_id) values
    ('workbook', 'P-0011', 11),
    ('workbook', 'P-0019', 19);
  insert into public.contact_identifiers (contact_id, type, value) values
    (12, 'npi', '1000000012'),
    (13, 'npi', '1000000012');

  insert into public.contact_restrictions (contact_id, source, reason_code) values
    (14, 'manual', 'requested');
`;

let database: PGlite;

beforeAll(async () => {
  database = await createTestDatabase();
  await database.exec(FIXTURES);
}, 120_000);

afterAll(() => database?.close());

function openTool(pool: SqlPool = poolOf(database), userId = MEMBER) {
  return openRegisteredTool<ProspectPage>(findProspects, pool, userId);
}

async function find(args: object, userId = MEMBER): Promise<ProspectPage> {
  const { content, structuredContent, isError } = await openTool(
    undefined,
    userId,
  )(args);
  expect(isError).toBeUndefined();
  expect(JSON.parse(content[0].text)).toEqual(structuredContent);
  return structuredContent!;
}

const matchesOf = ({ candidates }: ProspectPage) =>
  candidates.map(({ type, id, matched_on }) => [`${type}:${id}`, matched_on]);

const EMPTY = { ambiguous: false, candidates: [], next_cursor: null };

describe("find_prospects", () => {
  let logged: unknown[];

  beforeEach(() => {
    logged = [];
    const record = (...line: unknown[]) => void logged.push(...line);
    vi.spyOn(console, "log").mockImplementation(record);
    vi.spyOn(console, "error").mockImplementation(record);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("finds a provider by id with their accounts, channel types and flags", async () => {
    expect(await find({ provider_id: 11 })).toEqual({
      ambiguous: false,
      candidates: [
        {
          type: "provider",
          id: 11,
          revision: expect.stringMatching(REVISION),
          name: "Ada Able",
          matched_on: ["id"],
          accounts: [
            { organization_id: 1, name: "Harbor Surgical", role: "owner" },
          ],
          channels: [
            {
              kind: "email",
              scope: "direct",
              organization_id: null,
              suppressed: false,
            },
            {
              kind: "phone",
              scope: "direct",
              organization_id: null,
              suppressed: false,
            },
            {
              kind: "phone",
              scope: "shared",
              organization_id: 1,
              suppressed: false,
            },
          ],
          contactable: true,
          suppressed: false,
        },
      ],
      next_cursor: null,
    });
  });

  it("finds an organization by id with its billing links", async () => {
    const { ambiguous, candidates } = await find({ organization_id: 1 });

    expect(ambiguous).toBe(false);
    expect(candidates).toEqual([
      {
        type: "organization",
        id: 1,
        revision: expect.stringMatching(REVISION),
        name: "Harbor Surgical",
        matched_on: ["id"],
        accounts: [
          { organization_id: 3, name: "Ledger Billing", role: "rcm_firm" },
        ],
        channels: [
          {
            kind: "phone",
            scope: "shared",
            organization_id: 1,
            suppressed: false,
          },
        ],
        contactable: true,
        suppressed: false,
        company_type: "provider",
        current_vendor: null,
      },
    ]);
    expect((await find({ organization_id: 3 })).candidates[0].accounts).toEqual(
      [
        { organization_id: 1, name: "Harbor Surgical", role: "practice" },
        { organization_id: 2, name: "Harbor Dermatology", role: "practice" },
      ],
    );
  });

  it("returns the company type and current vendor name of an organization", async () => {
    const typeAndVendor = async (organization_id: number) => {
      const { candidates } = await find({ organization_id });
      return candidates.map(({ company_type, current_vendor }) => ({
        company_type,
        current_vendor,
      }));
    };

    expect(await typeAndVendor(5)).toEqual([
      { company_type: "provider", current_vendor: "Ledger Billing" },
    ]);
    expect(await typeAndVendor(3)).toEqual([
      { company_type: "rcm", current_vendor: null },
    ]);
  });

  it("finds a business by part of its name, with its providers", async () => {
    const page = await find({ business_name: "  harbor surg " });

    expect(page.ambiguous).toBe(true);
    expect(matchesOf(page)).toEqual([
      ["organization:1", ["business_name"]],
      ["provider:11", ["business_name"]],
      ["provider:12", ["business_name"]],
      ["provider:13", ["business_name"]],
    ]);
  });

  it("does not treat a business name as a pattern", async () => {
    expect(await find({ business_name: "Harbor%" })).toEqual(EMPTY);
  });

  it("is not ambiguous when a business has one provider", async () => {
    const page = await find({ business_name: "Quiet" });

    expect(page.ambiguous).toBe(false);
    expect(matchesOf(page).map(([key]) => key)).toEqual([
      "organization:4",
      "provider:14",
    ]);
  });

  it("finds a provider by source ID", async () => {
    const page = await find({ external_id: "P-0011" });

    expect(page.ambiguous).toBe(false);
    expect(matchesOf(page)).toEqual([["provider:11", ["external_id"]]]);
  });

  it("reports an NPI held by two providers as ambiguous", async () => {
    const page = await find({ external_id: "1000000012" });

    expect(page.ambiguous).toBe(true);
    expect(matchesOf(page).map(([key]) => key)).toEqual([
      "provider:12",
      "provider:13",
    ]);
  });

  it.each([
    ["phone", { phone: "15550100011" }],
    ["email", { email: "ADA@example.invalid" }],
  ])("matches a direct %s to one provider", async (_kind, args) => {
    const page = await find(args);

    expect(page.ambiguous).toBe(false);
    expect(matchesOf(page)).toEqual([["provider:11", ["direct_channel"]]]);
  });

  it("returns the practice and every permitted provider for a shared number", async () => {
    const page = await find({ phone: "(555) 010-1000" });

    expect(page.ambiguous).toBe(true);
    expect(matchesOf(page)).toEqual([
      ["organization:1", ["practice_channel"]],
      ["provider:11", ["shared_channel"]],
      ["provider:12", ["shared_channel"]],
      ["provider:13", ["shared_channel"]],
    ]);
  });

  it("stays ambiguous when a shared number leads to one provider", async () => {
    const page = await find({ phone: "555-010-4000" });

    expect(page.ambiguous).toBe(true);
    expect(matchesOf(page)).toEqual([
      ["organization:4", ["practice_channel"]],
      ["provider:14", ["shared_channel"]],
    ]);
  });

  it("reports a personal address listed by two providers as ambiguous", async () => {
    const page = await find({ email: "team@example.invalid" });

    expect(page.ambiguous).toBe(true);
    expect(matchesOf(page)).toEqual([
      ["provider:16", ["direct_channel"]],
      ["provider:17", ["direct_channel"]],
    ]);
  });

  it("does not assign a number to its current holder when another held it before", async () => {
    const page = await find({ phone: "555-010-0077" });

    expect(page.ambiguous).toBe(true);
    expect(matchesOf(page)).toEqual([
      ["provider:16", ["former_channel"]],
      ["provider:17", ["direct_channel"]],
    ]);
  });

  it("flags a do-not-contact provider and the channels they share", async () => {
    const { candidates } = await find({ business_name: "Quiet Clinic" });

    expect(
      candidates.map(({ id, contactable, suppressed, channels }) => ({
        id,
        contactable,
        suppressed,
        channels: channels.map((channel) => channel.suppressed),
      })),
    ).toEqual([
      { id: 4, contactable: false, suppressed: true, channels: [true] },
      { id: 14, contactable: false, suppressed: true, channels: [true, true] },
    ]);
  });

  it.each([
    ["do-not-contact", 14, { contactable: false, suppressed: true }],
    ["only suppressed channels", 18, { contactable: false, suppressed: true }],
    [
      "no channel",
      15,
      { accounts: [], channels: [], contactable: false, suppressed: false },
    ],
    ["an open direct channel", 11, { contactable: true, suppressed: false }],
    [
      "one suppressed and one open channel",
      20,
      { contactable: true, suppressed: false },
    ],
  ])(
    "reports whether a provider can be contacted: %s",
    async (_label, provider_id, expected) => {
      const { candidates } = await find({ provider_id });

      expect(candidates).toEqual([
        expect.objectContaining({ id: provider_id, ...expected }),
      ]);
    },
  );

  it("pages through a shared match without losing the ambiguity", async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: ProspectPage = await find({
        phone: OFFICE_PHONE,
        limit: 1,
        ...(cursor && { cursor }),
      });
      expect(page.ambiguous).toBe(true);
      expect(page.candidates).toHaveLength(1);
      seen.push(`${page.candidates[0].type}:${page.candidates[0].id}`);
      cursor = page.next_cursor;
    } while (cursor);

    expect(seen).toEqual([
      "organization:1",
      "provider:11",
      "provider:12",
      "provider:13",
    ]);
  });

  it.each([
    ["provider id", { provider_id: 19 }, { provider_id: 999 }],
    ["organization id", { organization_id: 9 }, { organization_id: 999 }],
    ["source ID", { external_id: "P-0019" }, { external_id: "P-0999" }],
    ["phone", { phone: HIDDEN_PHONE }, { phone: "555-010-9999" }],
    ["business", { business_name: "Hidden" }, { business_name: "Nowhere" }],
  ])(
    "answers a restricted %s exactly like one that does not exist",
    async (_label, restricted, missing) => {
      expect(await find(restricted)).toEqual(EMPTY);
      expect(await find(missing)).toEqual(EMPTY);
    },
  );

  it("does not let a cursor for a restricted record reveal it", async () => {
    const page = await find({
      phone: OFFICE_PHONE,
      cursor: "organization:9",
    });

    expect(matchesOf(page).map(([key]) => key)).toEqual([
      "provider:11",
      "provider:12",
      "provider:13",
    ]);
    expect(JSON.stringify(page)).not.toContain("Hidden");
  });

  it("returns nothing to a caller without a CRM membership", async () => {
    expect(await find({ phone: OFFICE_PHONE }, OUTSIDER)).toEqual(EMPTY);
  });

  it.each([
    ["no search field", {}],
    ["two search fields", { provider_id: 11, email: "ada@example.invalid" }],
  ])(
    "asks for exactly one search field when given %s",
    async (_label, args) => {
      await expect(openTool()(args)).rejects.toThrow(
        "Provide exactly one of business_name, provider_id, organization_id, external_id, email, phone",
      );
    },
  );

  it.each([
    [{ phone: "12345" }, "7 to 20 digits"],
    [{ email: "not an email" }, "one email address"],
    [{ provider_id: 11, cursor: "11" }, "next_cursor"],
  ])("explains how to correct %j", async (args, message) => {
    await expect(openTool()(args)).rejects.toThrow(message);
  });

  it("hides database details and the search value when the search fails", async () => {
    const failing: SqlPool = {
      connect: async () => {
        throw new Error("connection to synthetic-host refused");
      },
    };

    const result = await openTool(failing)({ email: "ada@example.invalid" });

    expect(result).toEqual({
      content: [
        {
          type: "text",
          text: "Error: could not search prospects. Try again, with a smaller limit if it keeps failing.",
        },
      ],
      isError: true,
    });
    expect(logged.join("\n")).toContain("synthetic-host");
    expect(logged.join("\n")).not.toContain("ada@example.invalid");
  });
});
