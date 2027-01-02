import type { PGlite } from "@electric-sql/pglite";
import { isSalesSummary } from "../../../src/components/atomic-crm/companies/vendorTextRule.ts";
import { createTestDatabase } from "../mcp/testDatabase.ts";
import { findTextReasons } from "./salesPrivacy.ts";

let database: PGlite;

beforeAll(async () => {
  database = await createTestDatabase();
}, 60_000);

afterAll(() => database.close());

const readVerdicts = async (text: string) => {
  const { rows } = await database.query<{ is_accepted: boolean }>(
    "select crm_private.is_sales_summary($1) as is_accepted",
    [text],
  );
  return {
    form: isSalesSummary(text),
    database: rows[0].is_accepted,
    capture: findTextReasons(text).length === 0,
  };
};

describe("birth dates in a sales summary", () => {
  it.each([
    "Patient Pat Sample, born 01/02/1990",
    "patient pat sample born 1-2-90",
    "Pat Sample was born on January 2, 1990",
    "Pat Sample, born 2nd of January 1990",
    "Pat Sample (born: 1990-01-02)",
    "Patient Pat Sample\nborn in 1990",
    "Pat Sample, birthday 01/02/1990",
    "Pat Sample, birthdate unknown",
    "Patient Pat Sample (01/02/1990)",
    "Patient Pat Sample, Jan 2, 1990",
    "pt Pat Sample 2 January 1990",
  ])("refuses %j everywhere", async (text) => {
    expect(await readVerdicts(text)).toEqual({
      form: false,
      database: false,
      capture: false,
    });
  });

  it.each([
    "The practice was born in 2019",
    "Born and raised in Ohio, 20 years in practice",
    "Her birthday is next week, call after 01/12/2027",
    "Patient intake walkthrough moved to 01/12/2027",
    "Moved the demo to 2 PT on January 12, 2027",
    "Outpatient clinic open since 01/02/1990",
    "Patient care is the focus since 1985",
    "Serving patients since January 2, 1990",
  ])("accepts %j everywhere", async (text) => {
    expect(await readVerdicts(text)).toEqual({
      form: true,
      database: true,
      capture: true,
    });
  });
});
