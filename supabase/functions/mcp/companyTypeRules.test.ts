import type { PGlite } from "@electric-sql/pglite";
import { createRlsPostgres } from "./rlsPostgres.ts";
import { applyMigrations, createTestDatabase, poolOf } from "./testDatabase.ts";

const MIGRATION = "20261230100000_crm_company_type.sql";
const MEMBER = "00000000-0000-4000-8000-000000000001";
const COLLEAGUE = "00000000-0000-4000-8000-000000000002";

const LEDGER_RCM = 1;
const OTHER_RCM = 2;
const PRACTICE = 3;
const HIDDEN_RCM = 9;

const MEMBERS = `
  insert into auth.users (id, email, is_sso_user) values
    ('${MEMBER}', 'member@example.invalid', false),
    ('${COLLEAGUE}', 'colleague@example.invalid', true);
`;
const COMPANIES = `
  insert into public.fixture_runs (run_id) values ('other-run');
  insert into public.companies (id, name, company_type, fixture_run_id) values
    (${LEDGER_RCM}, 'Ledger Billing', 'rcm', null),
    (${OTHER_RCM}, 'Other Billing', 'rcm', null),
    (${PRACTICE}, 'Harbor Surgical', 'provider', null),
    (${HIDDEN_RCM}, 'Hidden Billing', 'rcm', 'other-run');
  select setval(pg_get_serial_sequence('public.companies', 'id'), 100);
`;

const OUTSIDE_VENDOR = {
  vendor_arrangement: "outside_vendor",
  vendor_name: "Ledger Billing",
  vendor_type: "rcm_company",
  vendor_company_id: LEDGER_RCM,
  vendor_handles: "Billing and appeals",
  vendor_known: "Contract renews in March",
  vendor_source: "Told us on a call",
};
const CLEARED = Object.fromEntries(
  Object.keys(OUTSIDE_VENDOR).map((column) => [column, null]),
);

type Values = Record<string, unknown>;

describe("company type and vendor facts", () => {
  let template: PGlite;
  let database: PGlite;

  beforeAll(async () => {
    template = await createTestDatabase();
    await template.exec(MEMBERS + COMPANIES);
  }, 120_000);

  afterAll(() => template?.close());

  beforeEach(async () => {
    database = (await template.clone()) as PGlite;
  }, 30_000);

  afterEach(() => database.close());

  const queryAs = async (userId: string, sql: string, params: unknown[]) =>
    (await createRlsPostgres(poolOf(database), {
      role: "authenticated",
      sub: userId,
    }).query(sql, params)) as Values[];

  const insertCompany = async (values: Values, userId = MEMBER) => {
    const entries = Object.entries({ name: "New Clinic", ...values });
    const [row] = await queryAs(
      userId,
      `insert into public.companies (${entries.map(([column]) => column)})
       values (${entries.map((_, index) => `$${index + 1}`)}) returning *`,
      entries.map(([, value]) => value),
    );
    return row;
  };

  const updateCompany = async (
    id: unknown,
    values: Values,
    userId = MEMBER,
  ) => {
    const entries = Object.entries(values);
    const [row] = await queryAs(
      userId,
      `update public.companies
       set ${entries.map(([column], index) => `${column} = $${index + 2}`)}
       where id = $1 returning *`,
      [id, ...entries.map(([, value]) => value)],
    );
    return row;
  };

  const readCompany = async (id: unknown) => {
    const { rows } = await database.query<Values>(
      "select * from public.companies where id = $1",
      [id],
    );
    return rows[0];
  };

  const refusal = async (write: Promise<unknown>) => {
    const error = await write.then(
      () => null,
      (reason: Values) => reason,
    );
    if (!error) throw new Error("the write was accepted");
    const { code, hint, message, detail } = error;
    return { code, hint, text: `${message} ${detail ?? ""}` };
  };

  const salesIdOf = async (userId: string) =>
    (
      await database.query<{ id: number }>(
        "select id from public.sales where user_id = $1",
        [userId],
      )
    ).rows[0].id;

  const backdateFacts = (id: unknown) =>
    database.exec(`
      set session_replication_role = replica;
      update public.companies set vendor_learned_on = '2026-01-02' where id = ${id};
      reset session_replication_role;`);

  const stampsOf = async (id: unknown) => {
    const { rows } = await database.query<Values>(
      `select vendor_learned_on::text as learned_on, vendor_recorded_by as recorded_by,
         vendor_learned_on = current_date as is_today
       from public.companies where id = $1`,
      [id],
    );
    return rows[0];
  };

  it("saves a company as provider by default or as rcm", async () => {
    const unspecified = await insertCompany({});
    const billing = await insertCompany({ company_type: "rcm" });
    const changed = await updateCompany(unspecified.id, {
      company_type: "rcm",
    });

    expect(unspecified.company_type).toBe("provider");
    expect(billing.company_type).toBe("rcm");
    expect(changed.company_type).toBe("rcm");
  });

  it.each([["payer"], ["Provider"], [""], [null]])(
    "refuses %j as a company type without echoing the row",
    async (company_type) => {
      const created = await refusal(
        insertCompany({ name: "Private Clinic", company_type }),
      );
      const updated = await refusal(updateCompany(PRACTICE, { company_type }));

      for (const { code, hint, text } of [created, updated]) {
        expect({ code, hint }).toEqual({
          code: "22023",
          hint: "crm_company_type_invalid",
        });
        expect(text).not.toMatch(/Private Clinic|Harbor Surgical|payer/);
      }
      expect((await readCompany(PRACTICE)).company_type).toBe("provider");
    },
  );

  it("refuses vendor facts on an rcm company until they are cleared", async () => {
    const onInsert = await refusal(
      insertCompany({ ...OUTSIDE_VENDOR, company_type: "rcm" }),
    );
    const onUpdate = await refusal(
      updateCompany(OTHER_RCM, { vendor_arrangement: "in_house" }),
    );
    await updateCompany(PRACTICE, OUTSIDE_VENDOR);
    const onChange = await refusal(
      updateCompany(PRACTICE, { company_type: "rcm" }),
    );
    await updateCompany(PRACTICE, CLEARED);
    const afterClearing = await updateCompany(PRACTICE, {
      company_type: "rcm",
    });

    expect([onInsert.hint, onUpdate.hint, onChange.hint]).toEqual(
      Array(3).fill("crm_company_vendor_on_rcm"),
    );
    expect(afterClearing.company_type).toBe("rcm");
  });

  it("makes a company an RCM company when it is linked as a billing firm", async () => {
    const firm = await insertCompany({ name: "New Billing" });

    await queryAs(
      MEMBER,
      "insert into public.rcm_practice_links (rcm_company_id, practice_company_id) values ($1, $2)",
      [firm.id, PRACTICE],
    );

    expect((await readCompany(firm.id)).company_type).toBe("rcm");
    expect((await readCompany(PRACTICE)).company_type).toBe("provider");
  });

  it("returns the type and vendor columns after the existing ones in companies_summary", async () => {
    await updateCompany(PRACTICE, OUTSIDE_VENDOR);

    const [row] = await queryAs(
      MEMBER,
      "select * from public.companies_summary where id = $1",
      [PRACTICE],
    );

    expect(row).toMatchObject({ company_type: "provider", ...OUTSIDE_VENDOR });
    expect(Object.keys(row).slice(-11)).toEqual([
      "nb_contacts",
      "company_type",
      "vendor_arrangement",
      "vendor_name",
      "vendor_type",
      "vendor_company_id",
      "vendor_handles",
      "vendor_known",
      "vendor_source",
      "vendor_learned_on",
      "vendor_recorded_by",
    ]);
  });

  it.each([
    ["an unknown arrangement", { vendor_arrangement: "sometimes" }],
    [
      "an unknown vendor type",
      { vendor_arrangement: "outside_vendor", vendor_type: "bank" },
    ],
    ["a note without an arrangement", { vendor_known: "Renews in March" }],
    ["a name without an arrangement", { vendor_name: "Ledger Billing" }],
    [
      "a vendor name for in-house work",
      { vendor_arrangement: "in_house", vendor_name: "Ledger Billing" },
    ],
    [
      "a vendor company for an unknown arrangement",
      { vendor_arrangement: "not_known", vendor_company_id: LEDGER_RCM },
    ],
  ])("refuses %s", async (_label, values) => {
    const { hint } = await refusal(updateCompany(PRACTICE, values));

    expect(hint).toBe("crm_company_vendor_invalid");
  });

  describe.each([
    ["vendor_name"],
    ["vendor_handles"],
    ["vendor_known"],
    ["vendor_source"],
  ])("the text rule on %s", (column) => {
    it.each([
      ["patient", "Patient MRN 5550199"],
      ["claim", "Asked about claim number 5550199"],
      ["email", "From: 5550199@example.invalid"],
      ["overlong", "5550199 ".repeat(80)],
    ])("refuses %s details without echoing them", async (_label, text) => {
      const { code, hint, ...error } = await refusal(
        updateCompany(PRACTICE, { ...OUTSIDE_VENDOR, [column]: text }),
      );

      expect({ code, hint }).toEqual({
        code: "22023",
        hint: "crm_company_vendor_text",
      });
      expect(error.text).not.toContain("5550199");
      expect((await readCompany(PRACTICE))[column]).toBeNull();
    });

    it("trims a plain note and saves a blank one as empty", async () => {
      const plain = await updateCompany(PRACTICE, {
        ...OUTSIDE_VENDOR,
        [column]: "  Handles NSA disputes \n",
      });
      const blank = await updateCompany(PRACTICE, { [column]: " \n" });

      expect(plain[column]).toBe("Handles NSA disputes");
      expect(blank[column]).toBeNull();
    });
  });

  it("refuses a vendor pointer to a provider, itself, another scope or nothing", async () => {
    const provider = await insertCompany({ name: "Second Clinic" });
    const targets = [provider.id, PRACTICE, HIDDEN_RCM, 999_999];

    const refusals: Awaited<ReturnType<typeof refusal>>[] = [];
    for (const vendor_company_id of targets) {
      refusals.push(
        await refusal(
          updateCompany(PRACTICE, { ...OUTSIDE_VENDOR, vendor_company_id }),
        ),
      );
    }
    const ownFormerType = await refusal(
      updateCompany(OTHER_RCM, {
        ...OUTSIDE_VENDOR,
        company_type: "provider",
        vendor_company_id: OTHER_RCM,
      }),
    );

    expect([...refusals, ownFormerType]).toEqual(
      Array(5).fill({
        code: "22023",
        hint: "crm_company_vendor_target",
        text: "invalid vendor company ",
      }),
    );
  });

  it("creates no account link and no deal for a vendor pointer", async () => {
    await updateCompany(PRACTICE, OUTSIDE_VENDOR);

    const { rows } = await database.query(`
      select (select count(*)::int from public.rcm_practice_links) as links,
        (select count(*)::int from public.deals) as deals`);

    expect(rows).toEqual([{ links: 0, deals: 0 }]);
  });

  it("refuses turning an rcm company back to provider while a provider points to it", async () => {
    await updateCompany(PRACTICE, OUTSIDE_VENDOR);

    const { hint } = await refusal(
      updateCompany(LEDGER_RCM, { company_type: "provider" }),
    );
    await updateCompany(PRACTICE, { vendor_company_id: null });
    const released = await updateCompany(LEDGER_RCM, {
      company_type: "provider",
    });

    expect(hint).toBe("crm_company_vendor_target");
    expect(released.company_type).toBe("provider");
  });

  it("keeps the vendor name and stamps when the vendor company is deleted", async () => {
    await updateCompany(PRACTICE, OUTSIDE_VENDOR);
    await backdateFacts(PRACTICE);

    await queryAs(
      COLLEAGUE,
      "delete from public.companies where id = $1 returning id",
      [LEDGER_RCM],
    );

    expect(await readCompany(LEDGER_RCM)).toBeUndefined();
    expect(await readCompany(PRACTICE)).toMatchObject({
      ...OUTSIDE_VENDOR,
      vendor_company_id: null,
    });
    expect(await stampsOf(PRACTICE)).toEqual({
      learned_on: "2026-01-02",
      recorded_by: await salesIdOf(MEMBER),
      is_today: false,
    });
  });

  it("stamps the date and recorder only when the facts change", async () => {
    const member = await salesIdOf(MEMBER);
    const colleague = await salesIdOf(COLLEAGUE);
    const forged = {
      vendor_learned_on: "2020-01-01",
      vendor_recorded_by: colleague,
    };
    const past = {
      learned_on: "2026-01-02",
      recorded_by: member,
      is_today: false,
    };

    const { id } = await insertCompany({ ...OUTSIDE_VENDOR, ...forged });
    expect(await stampsOf(id)).toMatchObject({
      recorded_by: member,
      is_today: true,
    });

    await backdateFacts(id);
    await updateCompany(id, { ...forged, name: "Renamed Clinic" }, COLLEAGUE);
    expect(await stampsOf(id)).toEqual(past);

    await updateCompany(id, { vendor_company_id: OTHER_RCM }, COLLEAGUE);
    expect(await stampsOf(id)).toEqual(past);

    await updateCompany(id, { vendor_known: "Renews in April" }, COLLEAGUE);
    expect(await stampsOf(id)).toMatchObject({
      recorded_by: colleague,
      is_today: true,
    });

    await updateCompany(id, { ...CLEARED, ...forged });
    expect(await stampsOf(id)).toEqual({
      learned_on: null,
      recorded_by: null,
      is_today: null,
    });
  });

  it("keeps the facts and date when the person who recorded them is deleted", async () => {
    await updateCompany(PRACTICE, OUTSIDE_VENDOR, COLLEAGUE);
    await backdateFacts(PRACTICE);

    await database.query("delete from public.sales where user_id = $1", [
      COLLEAGUE,
    ]);

    expect(await readCompany(PRACTICE)).toMatchObject(OUTSIDE_VENDOR);
    expect(await stampsOf(PRACTICE)).toEqual({
      learned_on: "2026-01-02",
      recorded_by: null,
      is_today: false,
    });
  });
});

it("backfills rcm for companies linked as a billing firm and provider for every other one", async () => {
  const database = await createTestDatabase({ until: MIGRATION });
  await database.exec(`
    insert into public.companies (id, name) values
      (1, 'Ledger Billing'), (2, 'Harbor Surgical'), (3, 'Harbor Dermatology'), (4, 'Quiet Clinic');
    insert into public.rcm_practice_links (rcm_company_id, practice_company_id) values (1, 2), (1, 3);`);

  await applyMigrations(database, { from: MIGRATION });

  const { rows } = await database.query(
    "select id, company_type from public.companies order by id",
  );
  expect(rows).toEqual([
    { id: 1, company_type: "rcm" },
    { id: 2, company_type: "provider" },
    { id: 3, company_type: "provider" },
    { id: 4, company_type: "provider" },
  ]);
  await database.close();
}, 120_000);
