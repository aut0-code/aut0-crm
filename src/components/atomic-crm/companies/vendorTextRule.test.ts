import { MAX_VENDOR_TEXT_LENGTH } from "./vendorFacts";
import { findRefusedVendorFields, isSalesSummary } from "./vendorTextRule";

const OPAQUE_RUN = "aB3d".repeat(16);

const ACCEPTED = [
  "Meridian Claims Law",
  "NSA disputes",
  "Works on contingency. The group says updates are slow.",
  "Learned on a call",
  "Date: Dec 17, 2026",
  "Patients like them",
  "Outpatient names are not shared",
  "Handles claims and appeals since 2019",
  "On call, they wrote back quickly",
  "From the website",
  "Costs > 5% of awards",
  "Costs\u00a0> 5% of awards",
  "On\u00a0call, they wrote back quickly",
  "They sent a pdf",
  OPAQUE_RUN.slice(1),
  OPAQUE_RUN.toLowerCase(),
  "x".repeat(MAX_VENDOR_TEXT_LENGTH),
  "\u{1F600}".repeat(MAX_VENDOR_TEXT_LENGTH),
];

const REFUSED: [rule: string, examples: string[]][] = [
  ["blank text", ["", " \n\t"]],
  ["text over the limit", ["x".repeat(MAX_VENDOR_TEXT_LENGTH + 1)]],
  ["an opaque run", [OPAQUE_RUN, `See ${OPAQUE_RUN}=`]],
  [
    "a patient identifier",
    [
      "Patient MRN 4471 asked for an update",
      "date of birth",
      "Medical Record No",
    ],
  ],
  ["a patient record", ["patient's name", "Patient_ID", "patient chart"]],
  ["a labeled patient", ["pt: Synthetic", "Patients = synthetic"]],
  ["a diagnosis", ["ICD-10-CM codes: Z00", "dx: sprain", "diagnosis M54"]],
  ["a claim reference", ["claim no. AB-7", "Appeal: ref 12", "IDR case #9"]],
  ["a claim number", ["dispute 20261234", "denial AB-1234"]],
  ["a claim id", ["claim id", "arbitration-ID"]],
  [
    "a labeled claim detail",
    ["claim status: open", "EOB denial reason = late"],
  ],
  ["a claim line", ["claim: open", "Update\n  Denial = late"]],
  ["a mail header", ["Subject: update", "Update\n* Reply-To: x", "X-Tag: a"]],
  ["a mail date", ["Date: Thu, 17 Dec 2026", "Update\ndate: 7 Dec 2026"]],
  ["inline data", ["data:text/plain;base64,QQ"]],
  ["a file name", ["see notes.pdf", "Scan.JPEG"]],
  ["an attachment", ["See attached", "Attachments: two"]],
  ["quoted mail", ["> hello", "Update\n > hello"]],
  [
    "quoted mail after a Unicode blank",
    ["\u00a0> Synthetic quote", "Update\n\u200b> hello", "\u3000> hello"],
  ],
  [
    "a quoted reply",
    ["On Thursday they wrote:", "On Thursday\nSynthetic Person\nwrote:"],
  ],
  [
    "a quoted reply with Unicode blanks",
    ["On\u00a0Tue, Example wrote:", "On\u200bTue, Example\u202fwrote:"],
  ],
  ["a forwarded message", ["-- Original Message", "Forwarded message"]],
  ["automatic mail", ["Unsubscribe", "Out of office", "autoreply"]],
];

describe("isSalesSummary", () => {
  it.each(ACCEPTED)("accepts %j", (text) => {
    expect(isSalesSummary(text)).toBe(true);
  });

  it.each(
    REFUSED.flatMap(([rule, examples]) =>
      examples.map((text) => ({ rule, text })),
    ),
  )("refuses $rule: $text", ({ text }) => {
    expect(isSalesSummary(text)).toBe(false);
  });
});

describe("findRefusedVendorFields", () => {
  const FACTS = {
    vendor_name: "Meridian Claims Law",
    vendor_handles: "NSA disputes",
    vendor_known: null,
    vendor_source: "Learned on a call",
  };

  it("refuses nothing when every fact is accepted or missing", () => {
    expect(findRefusedVendorFields(FACTS)).toEqual([]);
  });

  it("names each refused field, in the order of the dialog", () => {
    expect(
      findRefusedVendorFields({
        ...FACTS,
        vendor_source: "See attached",
        vendor_name: "Claim id",
      }),
    ).toEqual(["vendor", "source"]);
  });
});
