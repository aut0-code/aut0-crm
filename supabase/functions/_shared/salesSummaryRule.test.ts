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
    "Patient Pat Sample (01/02/2001)",
    "Patient Pat Sample D.O.B. 01/02/1990",
    "Patient Pat Sample D.O.B. 01/02/2001",
    "Pat Sample, DOB 01/02/2026",
    "Pat Sample, d/o/b: 01/02/2026",
    "Pat Sample, D O B 01/02/2026",
    "Pat Sample, D. O. B. January 2, 2026",
    "Pat Sample, date-of-birth 01/02/2026",
    "Pat Sample, born Jan-2-2001",
    "Pat Sample, birthday January 2,2001",
    "Pat Sample, born 2001/1/2",
    "Patient Pat Sample, Jan 2, 2001",
    "Patient Pat Sample, January 2,2001",
    "Patient Pat Sample, Jan-2-2001",
    "Patient Pat Sample, 2nd of January 2001",
    "Patient Pat Sample, 2001-01-02",
    "Patient Pat Sample, 2001 Jan 2",
    "Patient Pat Sample 1.2.2024",
    "Patient Pat Sample (1/2/90)",
    "Patient Pat Sample (01/02/01)",
    "01/02/2001, patient Pat Sample",
    "1990-01-02\nPat Sample, pt of the practice",
    "Patient Pat Sample (01/02/2025)",
    "Patient Pat Sample (01/02/2026)",
    "patient pat sample (01/02/2026)",
    "Called about patient Pat Sample (2026-01-02), no answer",
    "Patient Sample, Pat J. (Jan 2, 2026)",
    "Pt. Zoë O'Sample-Núñez ( 2nd of January 2026 )",
    "Patient Will Sample [1/2/26]",
    "Patient Pat Sample, January 2, 2026",
    "pt Pat Sample 01/02/2031",
    "01/02/2026, patient Pat Sample",
    "(2025-01-02) Patient Pat Sample called about billing",
    "Patient Pat Weeks (01/02/2026)",
    "Patient Pat Billings (01/02/2026)",
    "Patient Weeks, Pat (01/02/2026)",
    "Patient Billings, Pat [1/2/26]",
    "Patient Pat Weeks 01/02/2026",
    "Patient Pat Billings, January 2, 2026",
    "01/02/2026, patient Pat Weeks",
    "(01/02/2026) patient Pat Billings",
    "01/02/2026, patient Pat Billing",
    "Patient Pat Billing (01/02/2026)",
    "Patient Pat Care [01/02/2026]",
    "Patient Pat Q. Friday ( January 2, 2026 )",
    "Pt Sam Sessions (01/02/2026)",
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
    "Patient intake walkthrough moved to 01/12/27",
    "Patient intake walkthrough on 2027-01-12 at 10:30",
    "Patient intake walkthrough moved from 12/15/2026 to January 12, 2027",
    "On January 12, 2027 we start patient billing",
    "Call on 01/12/2027 at 2 PT",
    "Patient billing for 12 clinics, 2000 claims a month",
    "Patient portal live since 2019, 12 to 15 users",
    "Patient reminders go to 10 offices 2024 onward",
    "Pat Sample, D.O. Busy until 01/12/2027",
    "Patient intake walkthrough (01/12/2027)",
    "Patient Billing Kickoff (January 12, 2027)",
    "New patient packet review, 01/12/2027",
    "Patient-facing demo (01/12/2027)",
    "Demo at 2 PT (01/12/2027)",
    "Demo at 2 PT Tuesday, January 12, 2027",
    "Summit PT confirmed 01/12/2027",
    "Moved the demo with Summit PT to 01/12/2027",
    "On 01/12/2027 patient intake goes live",
    "Demo moved to 01/12/2027. Patient volume is up",
    "Patient meetings (01/12/2027)",
    "Patient reminders [01/12/2027]",
    "01/12/2027: patient meetings resume",
    "Patient payments review moved to 01/12/2027",
    "Patient Pat Weeks asked for a demo",
  ])("accepts %j everywhere", async (text) => {
    expect(await readVerdicts(text)).toEqual({
      form: true,
      database: true,
      capture: true,
    });
  });
});
