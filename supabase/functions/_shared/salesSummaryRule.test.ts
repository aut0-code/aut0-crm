import type { PGlite } from "@electric-sql/pglite";
import { isSalesSummary } from "../../../src/components/atomic-crm/companies/vendorTextRule.ts";
import { applyMigrations, createTestDatabase } from "../mcp/testDatabase.ts";
import { findTextReasons } from "./salesPrivacy.ts";

const MIGRATION = "20270102070000_crm_birth_date_text.sql";
const SCHEDULING_NOTES_SAVED_EARLIER = [
  "Demo at 2 PT Tue afternoon (01/12/2027)",
  "Demo at 2 PT Tue after lunch (01/12/2027)",
  "Demo at 12 PT Tue noon (01/12/2027)",
  "Demo at 2 PT Tue, January 12, 2027",
  "Patient collections demo (01/12/2027)",
  "Patient collections\u00a0demo 01/12/2027",
];

let database: PGlite;

beforeAll(async () => {
  database = await createTestDatabase({ until: MIGRATION });
  for (const note of SCHEDULING_NOTES_SAVED_EARLIER) {
    await database.query(
      "insert into public.companies (name, city, vendor_arrangement, vendor_known) values ($1, 'Old', 'in_house', $1)",
      [note],
    );
  }
  await applyMigrations(database, { from: MIGRATION });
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
    "Called at 2 pt Pat Sample (01/02/2026)",
    "Called at 2 PT Sun Sample (01/02/2026)",
    "Patient Wei Sun (01/02/2026)",
    "Patient Sun, January 2, 2026",
    "Patient Satō (01/02/2026)",
    "Patient Pat Sample rescheduled (01/02/2026)",
    "Patient – Pat Sample (01/02/2026)",
    "01/02/2026, patient Pat Sample asked for a demo",
    "Patient\u00a0Pat Sample (01/02/2026)",
    "Patient Pat\u202fBillings\u00a0(01/02/2026)",
    "01/02/2026,\u00a0patient Pat Weeks",
    "Pat Sample, date of\u00a0birth unknown",
    "Patient Pat Sample,\u00a0born 01/02/1990",
    "Called at 2 PT Tue Sample (01/02/2026)",
    "Called at 2 PT Tue afternoon Pat Weeks (01/02/2026)",
    "Called patient Tue afternoon, Pat Sample (01/02/2026)",
    "Patient Thu Knight (01/02/2026)",
    "Patient Thu Nights (01/02/2026)",
    "Patient Sun Morning (01/02/2026)",
    "Called at 2 PT Tue after lunch Pat Weeks (01/02/2026)",
    "Called at 12 PT Tue noon Pat Sample (01/02/2026)",
    "Called patient Tue before lunch, Pat Sample (01/02/2026)",
    "Called at 2 PT Tue next week Pat Weeks (01/02/2026)",
    "Called at 2 PT Tue Pat Billing (01/02/2026)",
    "Called at 2 PT Tue Day (01/02/2026)",
    "Called at 2 PT Tue about Pat Weeks (01/02/2026)",
    "Called at 2 PT Tue confirmed Pat Sample (01/02/2026)",
    "Patient Thu Noonan (01/02/2026)",
    "Patient Thu Day (01/02/2026)",
    "Patient Sun Noon (01/02/2026)",
    "Patient Thu rescheduled (01/02/2026)",
    "Patient Thu with Jane (01/02/2026)",
    // Known limit: after a short weekday the rule cannot tell "via Teams" from a name.
    "Demo at 2 PT Tue after lunch via Teams (01/12/2027)",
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
    "Demo at 2 PT Tue, January 12, 2027",
    "Demo at 2 PT Sun, January 10, 2027",
    "Demo at 2:30 p.m. PT Thurs. (01/14/2027)",
    "Demo with Summit PT Tue, January 12, 2027",
    "Demo at 2 PT this Sun, January 10, 2027",
    "Demo at 2 PT Zoom (01/12/2027)",
    "Demo at 2 PT – January 12, 2027",
    "Demo at 2 PT | January 12, 2027",
    "First patient Tue, January 12, 2027",
    "Patient collections demo (01/12/2027)",
    "Patient collections (01/12/2027)",
    "Patient no-show review (01/12/2027)",
    "Patient self pay demo [January 12, 2027]",
    "Patient self-pay follow-up (01/12/2027)",
    "Demo at 2 PT w/ Jane 01/12/2027",
    "Summit PT and billing team meeting (01/12/2027)",
    "Patient sessions resume 01/12/2027",
    "01/12/2027: patient collections demo",
    "01/12/2027: patient kiosks demo",
    "Demo at 2 PT Tue morning (01/12/2027)",
    "Demo at 2 PT Tue afternoon (01/12/2027)",
    "Demo at 2 PT Tue evening (01/12/2027)",
    "Demo at 2 PT Tue night (01/12/2027)",
    "Demo at 2 PT Tuesday afternoon (01/12/2027)",
    "Demo at 2 PT Tue afternoon, January 12, 2027",
    "Demo at 2 PT Sun evening (01/10/2027)",
    "Demo at 2 PT Tue afternoon with Jane (01/12/2027)",
    "Demo at 2 PT Tue the 12th of January 2027",
    "First patient Thurs. early morning [01/14/2027]",
    "First patient Thu in the morning, 01/14/2027",
    "Demo with Summit PT Fri a.m. (01/15/2027)",
    "Demo with Summit PT Wed at noon (01/13/2027)",
    "Demo at 2 PT Tue after lunch (01/12/2027)",
    "Demo at 11 PT Tue before lunch (01/12/2027)",
    "Demo at 12 PT Tue noon (01/12/2027)",
    "Demo at 12 PT Sun noon (01/10/2027)",
    "Demo at 2 PT Tue (after lunch), January 12, 2027",
    "Demo at 2 PT Tue after lunch with Jane (01/12/2027)",
    "First patient Thurs. just before noon, January 14, 2027",
    "First patient Fri late in the afternoon (01/15/2027)",
    "Demo with Summit PT Wed midday (01/13/2027)",
    "Demo with Summit PT Wed at noon PT (01/13/2027)",
    "Demo with Summit PT Fri by end of day [01/15/2027]",
    "Demo with Summit PT Fri after hours (01/15/2027)",
    "Demo at 2 PT Tue next week (01/12/2027)",
    "Demo at 2 PT Tue with Jane (01/12/2027)",
    "Demo at 2 PT Tue confirmed (01/12/2027)",
    "Demo at 2 PT Tue, confirmed with Jane (01/12/2027)",
    "Demo at 2 PT Sun for the billing team (01/10/2027)",
    "Demo at 2 PT Tuesday after lunch via Teams (01/12/2027)",
  ])("accepts %j everywhere", async (text) => {
    expect(await readVerdicts(text)).toEqual({
      form: true,
      database: true,
      capture: true,
    });
  });

  it.each(SCHEDULING_NOTES_SAVED_EARLIER)(
    "lets a company that already has the note %j change its city",
    async (note) => {
      await database.query(
        "update public.companies set city = 'New' where name = $1",
        [note],
      );

      const { rows } = await database.query(
        "select city, vendor_known from public.companies where name = $1",
        [note],
      );
      expect(rows).toEqual([{ city: "New", vendor_known: note }]);
    },
  );

  it.each(
    Array.from(
      "\u0085\u00a0\u1680\u2000\u2007\u200a\u2028\u2029\u202f\u205f\u3000\ufeff",
    ).map((blank) => [
      `U+${blank.charCodeAt(0).toString(16).padStart(4, "0")}`,
      blank,
    ]),
  )("reads %s as a space everywhere", async (_, blank) => {
    const scheduling = `Patient kiosks${blank}demo${blank}01/12/2027`;
    const birthDate = `Patient${blank}Pat${blank}Weeks${blank}(01/02/2026)`;

    const verdicts = [
      await readVerdicts(scheduling),
      await readVerdicts(birthDate),
    ];

    expect(verdicts).toEqual([
      { form: true, database: true, capture: true },
      { form: false, database: false, capture: false },
    ]);
  });
});
