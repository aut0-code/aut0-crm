import { readFileSync } from "node:fs";
import path from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import {
  applyMigrations,
  createTestDatabase,
  openTool,
  poolOf,
} from "./testDatabase.ts";
import {
  manageOpportunity,
  type Opportunity,
} from "./tools/manageOpportunity.ts";

const MEMBER = "00000000-0000-4000-8000-000000000001";
const ADA = 911;
const BO = 912;
const INPUTS = {
  cases_per_month: 60,
  win_rate_percent: 70,
  average_award: 1200,
  fee_percent: 15,
};

const MIGRATION = "20261230150000_crm_deal_estimate.sql";

let database: PGlite;
let amountsBefore: unknown[];
let amountsAfter: unknown[];

const readAmounts = async () =>
  (
    await database.query(
      "select name, to_jsonb(amount) as amount from public.deals order by name",
    )
  ).rows;

beforeAll(async () => {
  database = await createTestDatabase({ until: MIGRATION });
  await database.exec(`
    insert into auth.users (id, email) values ('${MEMBER}', 'member@example.invalid');
    insert into public.contacts (id, first_name) values (${ADA}, 'Ada'), (${BO}, 'Bo');
    insert into public.deals (name, stage, amount) values
      ('Empty', 'initial', null), ('Typed', 'initial', 12000), ('Zero', 'initial', 0);
  `);
  amountsBefore = await readAmounts();
  await applyMigrations(database, { from: MIGRATION });
  amountsAfter = await readAmounts();
}, 120_000);

afterAll(() => database?.close());

beforeEach(() => database.exec("delete from public.deals"));

type Values = Record<string, unknown>;

// As JSON, like the REST API, so numeric columns read as numbers.
const readDeal = async (id: number) => {
  const { rows } = await database.query<{ deal: Values }>(
    "select to_jsonb(deal) as deal from public.deals as deal where id = $1",
    [id],
  );
  return rows[0]?.deal;
};

const addDeal = async (values: Values = {}) => {
  const row = { name: "Synthetic deal", stage: "initial", ...values };
  const names = Object.keys(row);
  const { rows } = await database.query<{ id: number }>(
    `insert into public.deals (${names.join(", ")})
     values (${names.map((_, index) => `$${index + 1}`).join(", ")}) returning id`,
    Object.values(row),
  );
  return rows[0].id;
};

const updateDeal = async (id: number, values: Values) => {
  const changes = Object.keys(values).map(
    (name, index) => `${name} = $${index + 2}`,
  );
  await database.query(
    `update public.deals set ${changes.join(", ")} where id = $1`,
    [id, ...Object.values(values)],
  );
  return readDeal(id);
};

it("keeps every existing amount across the migration", () => {
  expect(amountsBefore).toEqual([
    { name: "Empty", amount: null },
    { name: "Typed", amount: 12000 },
    { name: "Zero", amount: 0 },
  ]);
  expect(amountsAfter).toEqual(amountsBefore);
});

describe("the yearly estimate", () => {
  it("computes 90,720 a year from 60 cases, 70%, $1,200 and 15%", async () => {
    const id = await addDeal(INPUTS);

    expect(await readDeal(id)).toMatchObject({
      amount: 90720,
      stage: "initial",
    });
  });

  it("rounds to the nearest dollar", async () => {
    const id = await addDeal({
      cases_per_month: 1,
      win_rate_percent: 50,
      average_award: 25,
      fee_percent: 1,
    });

    expect((await readDeal(id)).amount).toBe(2);
  });

  it.each([
    ["cases_per_month", 61, 92232],
    ["win_rate_percent", 50, 64800],
    ["average_award", 1000, 75600],
    ["fee_percent", 12.5, 75600],
  ])("updates when %s changes", async (name, value, amount) => {
    const id = await addDeal(INPUTS);

    expect((await updateDeal(id, { [name]: value })).amount).toBe(amount);
  });

  it.each(Object.keys(INPUTS))(
    "is removed when %s is cleared",
    async (name) => {
      const id = await addDeal(INPUTS);

      expect((await updateDeal(id, { [name]: null })).amount).toBeNull();
    },
  );

  it("replaces an amount sent while all four inputs are set", async () => {
    const id = await addDeal({ ...INPUTS, amount: 5 });
    expect((await readDeal(id)).amount).toBe(90720);

    expect((await updateDeal(id, { amount: 7 })).amount).toBe(90720);
  });

  it("keeps a typed or imported amount on a deal without the four inputs", async () => {
    const id = await addDeal({ amount: 12000 });

    expect((await updateDeal(id, { fee_percent: 15 })).amount).toBe(12000);
    expect((await updateDeal(id, { fee_percent: null })).amount).toBe(12000);
    expect((await updateDeal(id, { name: "Renamed" })).amount).toBe(12000);
  });
});

describe("the limits", () => {
  const REFUSED: [string, number][] = [
    ["fee_percent", 100.01],
    ["fee_percent", 100.001],
    ["fee_percent", 1000],
    ["fee_percent", -1],
    ["fee_percent", -0.001],
    ["win_rate_percent", 101],
    ["win_rate_percent", 100.001],
    ["win_rate_percent", -0.5],
    ["win_rate_percent", -0.001],
    ["term_months", 0],
    ["cases_per_month", -1],
    ["average_award", -1],
    ["amount", -1],
    ["term_months", 2147483648],
    ["cases_per_month", NaN],
    ["average_award", Infinity],
    ["amount", NaN],
  ];

  it.each(REFUSED)("refuses %s %s", async (name, value) => {
    const refusal = { code: "22023", hint: "crm_deal_estimate_invalid" };
    const id = await addDeal();

    await expect(addDeal({ [name]: value })).rejects.toMatchObject(refusal);
    await expect(updateDeal(id, { [name]: value })).rejects.toMatchObject(
      refusal,
    );
  });

  it.each([
    ["term_months", "0.9"],
    ["cases_per_month", "-0.4"],
    ["average_award", "-0.4"],
    ["amount", "-0.4"],
  ])("refuses %s %s before rounding it", async (name, value) => {
    const refusal = { code: "22023", hint: "crm_deal_estimate_invalid" };
    const id = await addDeal(INPUTS);
    const before = await readDeal(id);

    for (const [number, params] of [
      [value, []],
      ["$1::numeric", [value]],
    ] as const) {
      await expect(
        database.query(
          `insert into public.deals (name, stage, ${name}) values ('Bounds', 'initial', ${number})`,
          [...params],
        ),
      ).rejects.toMatchObject(refusal);
      await expect(
        database.query(
          `update public.deals set ${name} = ${number} where id = ${id}`,
          [...params],
        ),
      ).rejects.toMatchObject(refusal);
    }
    expect(await readDeal(id)).toEqual(before);
  });

  it("stores accepted decimals as whole numbers", async () => {
    const { rows } = await database.query<{ id: number }>(`
      insert into public.deals (name, stage, term_months, cases_per_month, average_award, amount)
      values ('Decimals', 'initial', 1.4, 0.4, 1200.5, 4500.50) returning id`);

    expect(await readDeal(rows[0].id)).toMatchObject({
      term_months: 1,
      cases_per_month: 0,
      average_award: 1201,
      amount: 4501,
    });
  });

  it("accepts the values at the limits", async () => {
    const id = await addDeal({
      fee_percent: 100,
      win_rate_percent: 0,
      term_months: 1,
      cases_per_month: 0,
      average_award: 0,
    });

    expect((await readDeal(id)).amount).toBe(0);
  });

  it("stores percentages inside the limits with two decimals", async () => {
    const id = await addDeal({ fee_percent: 99.999, win_rate_percent: 0.001 });
    expect(await readDeal(id)).toMatchObject({
      fee_percent: 100,
      win_rate_percent: 0,
    });

    expect(await updateDeal(id, { fee_percent: 12.345 })).toMatchObject({
      fee_percent: 12.35,
    });
  });
});

describe("deals opened and merged from participants", () => {
  let keyCount = 0;

  const manage = async (operation: object) => {
    const call = openTool<Opportunity>(
      manageOpportunity,
      poolOf(database),
      MEMBER,
    );
    const { content, isError } = await call({
      request_key: `estimate-${(keyCount += 1)}`,
      operation,
    });
    expect(isError, content[0].text).toBeUndefined();
  };

  const mergeBoIntoAda = async (target: Values, source: Values) => {
    const deal_id = await addDeal({ ...target, contact_ids: [ADA] });
    const from_deal_id = await addDeal({ ...source, contact_ids: [BO] });
    await manage({
      type: "link_participant",
      deal_id,
      provider_id: BO,
      from_deal_id,
    });
    expect(await readDeal(from_deal_id)).toBeUndefined();
    return readDeal(deal_id);
  };

  it("fills a deal that has no estimate from the merged one, keeping its own fee", async () => {
    const merged = await mergeBoIntoAda(
      { fee_percent: 10, amount: 0 },
      { ...INPUTS, term_months: 24 },
    );

    expect(merged).toMatchObject({
      fee_percent: 10,
      term_months: 24,
      cases_per_month: 60,
      win_rate_percent: 70,
      average_award: 1200,
      amount: 60480,
    });
  });

  it("keeps the estimate of a deal that has one, without mixing in other inputs", async () => {
    const merged = await mergeBoIntoAda(
      { amount: 50000, term_months: 12 },
      { ...INPUTS, term_months: 24 },
    );

    expect(merged).toMatchObject({
      fee_percent: 15,
      term_months: 12,
      cases_per_month: null,
      win_rate_percent: null,
      average_award: null,
      amount: 50000,
    });
  });

  it("takes the merged deal's typed estimate over a lone input", async () => {
    const merged = await mergeBoIntoAda(
      { average_award: 1200 },
      { amount: 500 },
    );

    expect(merged).toMatchObject({ average_award: null, amount: 500 });
  });

  it("keeps a worked-out estimate of zero", async () => {
    const worthless = { ...INPUTS, win_rate_percent: 0 };

    expect(await mergeBoIntoAda(worthless, { amount: 500 })).toMatchObject({
      ...worthless,
      amount: 0,
    });
    expect(
      await mergeBoIntoAda({ average_award: 900 }, worthless),
    ).toMatchObject({ ...worthless, amount: 0 });
  });

  it("keeps its own inputs when neither deal has an estimate", async () => {
    const merged = await mergeBoIntoAda(
      { average_award: 1200, amount: 0 },
      { average_award: 900, cases_per_month: 60 },
    );

    expect(merged).toMatchObject({
      average_award: 1200,
      cases_per_month: null,
      amount: 0,
    });
  });

  it("works out the estimate when the merged deal supplies the missing fee", async () => {
    const { fee_percent, ...inputs } = INPUTS;

    expect(await mergeBoIntoAda(inputs, { fee_percent })).toMatchObject({
      ...INPUTS,
      amount: 90720,
    });
    expect(await mergeBoIntoAda({ fee_percent }, inputs)).toMatchObject({
      ...INPUTS,
      amount: 90720,
    });
  });

  it.each([
    ["kept", "merged"],
    ["merged", "kept"],
  ])(
    "keeps the amount typed on the %s deal when the %s deal supplies the fee",
    async (typedOn) => {
      const typed = { ...INPUTS, fee_percent: null, amount: 50000 };
      const priced = { fee_percent: 15, term_months: 24 };
      const filled = { ...priced, amount: 50000 };

      const merged = await (typedOn === "kept"
        ? mergeBoIntoAda(typed, priced)
        : mergeBoIntoAda(priced, typed));

      expect(merged).toMatchObject(filled);
      expect(
        await updateDeal(merged.id as number, { name: "Renamed" }),
      ).toMatchObject(filled);
    },
  );

  it("keeps a typed amount and its inputs when neither deal has a fee", async () => {
    const typed = { ...INPUTS, fee_percent: null, amount: 50000 };

    expect(await mergeBoIntoAda(typed, { term_months: 24 })).toMatchObject({
      ...typed,
      term_months: 24,
    });
  });

  it("opens a deal from interest, and one from a split, without a fee or estimate", async () => {
    const unpriced = {
      fee_percent: null,
      term_months: null,
      cases_per_month: null,
      win_rate_percent: null,
      average_award: null,
      amount: null,
    };
    await manage({
      type: "log_interest",
      provider_id: ADA,
      interest: "expressed",
      channel: "call",
      direction: "inbound",
      occurred_at: "2026-01-02T09:00:00Z",
      summary: "Asked for an agreement",
    });
    const { rows: opened } = await database.query<{ id: number }>(
      "select * from public.deals",
    );
    expect(opened).toEqual([expect.objectContaining(unpriced)]);

    const id = opened[0].id;
    await updateDeal(id, { ...INPUTS, contact_ids: [ADA, BO] });
    await manage({ type: "split_participant", deal_id: id, provider_id: BO });

    const { rows: split } = await database.query(
      "select * from public.deals where id <> $1",
      [id],
    );
    expect(split).toEqual([expect.objectContaining(unpriced)]);
    expect((await readDeal(id)).amount).toBe(90720);
  });
});

it("defines the merge the same way in the schema file and the migrations", async () => {
  const schema = readFileSync(
    path.resolve(import.meta.dirname, "../../schemas/02_functions.sql"),
    "utf8",
  );
  const [definition] =
    schema.match(
      /create or replace function public\.link_deal_participant\([\s\S]*?\n\$\$;/,
    ) ?? [];
  expect(definition).toBeDefined();
  const readDefinition = async () =>
    (
      await database.query<{ definition: string }>(
        `select pg_get_functiondef(
          'public.link_deal_participant(text, bigint, bigint, bigint)'::regprocedure
        ) as definition`,
      )
    ).rows[0].definition;
  const migrated = await readDefinition();

  await database.exec(`begin; ${definition}`);
  const declared = await readDefinition();
  await database.exec("rollback");

  expect(declared).toBe(migrated);
});
