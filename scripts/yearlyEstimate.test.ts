import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  computeYearlyEstimate,
  type EstimateInputs,
} from "../src/components/atomic-crm/deals/dealUtils.ts";
import { createTestDatabase } from "../supabase/functions/mcp/testDatabase.ts";

const DATABASE_TIMEOUT_MS = 120_000;

let database: PGlite;

beforeAll(async () => {
  database = await createTestDatabase();
}, DATABASE_TIMEOUT_MS);

afterAll(() => database?.close());

const saveAndReadAmount = async (inputs: EstimateInputs) => {
  const { rows } = await database.query<{ amount: number | null }>(
    `insert into public.deals
       (name, stage, cases_per_month, win_rate_percent, average_award, fee_percent)
     values ('Synthetic deal', 'initial', $1, $2, $3, $4)
     returning to_jsonb(amount) as amount`,
    [
      inputs.cases_per_month,
      inputs.win_rate_percent,
      inputs.average_award,
      inputs.fee_percent,
    ],
  );
  return rows[0].amount;
};

it.each([
  { name: "a whole amount", inputs: [60, 70, 1200, 15], amount: 90720 },
  { name: "a half dollar", inputs: [1, 50, 25, 1], amount: 2 },
  { name: "a half thousand", inputs: [10, 25, 2333, 5], amount: 3500 },
  {
    name: "a half that floating point puts just below",
    inputs: [3, 70, 875, 15],
    amount: 3308,
  },
  {
    name: "two decimals in both percentages",
    inputs: [45, 33.33, 1215, 12.25],
    amount: 26788,
  },
  { name: "a win rate of 0", inputs: [60, 0, 1200, 15], amount: 0 },
  {
    name: "an amount past exact floating point products",
    inputs: [2_147_483_647, 99.99, 87_654, 99.99],
    amount: 2_258_374_636_442_094,
  },
  {
    name: "a division the database rounds up to a half",
    inputs: [54_844, 86.37, 16_399_529, 21.51],
    amount: 2_005_141_720_500,
  },
  {
    name: "a division the database keeps just below a half",
    inputs: [25_840, 94.71, 18_605_256, 35.85],
    amount: 1_958_819_424_786,
  },
  { name: "a missing number", inputs: [60, null, 1200, 15], amount: null },
])("previews the amount the database saves for $name", async (example) => {
  const [cases_per_month, win_rate_percent, average_award, fee_percent] =
    example.inputs;
  const inputs = {
    cases_per_month,
    win_rate_percent,
    average_award,
    fee_percent,
  };

  const preview = computeYearlyEstimate(inputs);

  expect(preview).toBe(example.amount);
  expect(await saveAndReadAmount(inputs)).toBe(preview);
});
