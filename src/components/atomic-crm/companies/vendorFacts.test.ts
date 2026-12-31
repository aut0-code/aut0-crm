import { HttpError } from "ra-core";

import { buildCompany } from "@/test/StoryWrapper";
import type { Company } from "../types";
import {
  getCompanyVendorSaveErrorKey,
  hasVendorChanges,
  NO_VENDOR_FACTS,
  toVendorDialogDraft,
  toVendorDialogPayload,
  type VendorChoice,
  type VendorDialogDraft,
} from "./vendorFacts";

const meridian: Partial<Company> = {
  vendor_arrangement: "outside_vendor",
  vendor_name: "Meridian Claims Law",
  vendor_type: "law_firm",
  vendor_company_id: null,
  vendor_handles: "NSA disputes",
  vendor_known: "Works on contingency.",
  vendor_source: "Learned on a call",
};

const save = (
  recorded: Partial<Company>,
  changes: Partial<VendorDialogDraft> = {},
) => {
  const company = buildCompany({
    ...recorded,
    vendor_learned_on: "2026-12-17",
    vendor_recorded_by: 3,
  });
  return toVendorDialogPayload(
    { ...toVendorDialogDraft(company), ...changes },
    company,
  );
};

const named = (
  name: string,
  companyId: number | null = null,
): VendorChoice => ({ kind: "outside_vendor", name, companyId });

describe("vendor dialog facts", () => {
  it("keeps an outside vendor as recorded, without the date and the recorder", () => {
    expect(save(meridian)).toEqual(meridian);
  });

  it.each(["in_house", "not_known"] as const)(
    "clears every other fact for %s",
    (kind) => {
      expect(save(meridian, { choice: { kind } })).toEqual({
        ...NO_VENDOR_FACTS,
        vendor_arrangement: kind,
      });
    },
  );

  it.each([undefined, null, "not_known"] as const)(
    "offers an empty vendor name when the arrangement is %s",
    (vendor_arrangement) => {
      const company = buildCompany({ vendor_arrangement });

      expect(toVendorDialogDraft(company).choice).toEqual(named(""));
    },
  );

  it("keeps notes recorded before the vendor was known", () => {
    expect(
      save(
        { vendor_arrangement: "not_known", vendor_known: "Asked twice." },
        { choice: named("Northline Billing") },
      ),
    ).toMatchObject({
      vendor_arrangement: "outside_vendor",
      vendor_name: "Northline Billing",
      vendor_known: "Asked twice.",
    });
  });

  it("links a CRM company without copying its name", () => {
    expect(save({}, { choice: named("Clearpath RCM", 9) })).toMatchObject({
      vendor_arrangement: "outside_vendor",
      vendor_company_id: 9,
      vendor_name: null,
    });
  });

  it("leaves the recorded name of an unchanged link alone", () => {
    const linked = { ...meridian, vendor_company_id: 9 };

    expect(save(linked)).toEqual(linked);
  });

  it("trims text and stores blank text as nothing", () => {
    expect(
      save(
        {},
        { choice: named("  Northline  "), handles: " ", known: " Fast " },
      ),
    ).toEqual({
      ...NO_VENDOR_FACTS,
      vendor_arrangement: "outside_vendor",
      vendor_name: "Northline",
      vendor_known: "Fast",
    });
  });

  it("records nothing when every field is blank", () => {
    expect(
      save(meridian, {
        choice: named(" "),
        type: "",
        handles: "",
        known: "",
        source: "",
      }),
    ).toEqual(NO_VENDOR_FACTS);
  });

  it.each<Partial<Company>>([
    {},
    meridian,
    { vendor_arrangement: "outside_vendor" },
    { vendor_arrangement: "in_house", vendor_known: "Asked twice." },
    { vendor_arrangement: "not_known", vendor_known: "Asked twice." },
  ])("sees no change in an untouched draft of %o", (recorded) => {
    const company = buildCompany(recorded);

    expect(hasVendorChanges(toVendorDialogDraft(company), company)).toBe(false);
  });

  it.each<[string, Partial<Company>, Partial<VendorDialogDraft>]>([
    ["another type", meridian, { type: "other" }],
    [
      "Not known in place of In house",
      { vendor_arrangement: "in_house", vendor_known: "Asked twice." },
      { choice: { kind: "not_known" } },
    ],
    [
      "Not known chosen again over its notes",
      { vendor_arrangement: "not_known", vendor_known: "Asked twice." },
      { choice: { kind: "not_known" } },
    ],
  ])("sees a change in %s", (_name, recorded, changes) => {
    const company = buildCompany(recorded);
    const draft = { ...toVendorDialogDraft(company), ...changes };

    expect(hasVendorChanges(draft, company)).toBe(true);
  });

  it("names refused text, and hides every other failure behind one message", () => {
    expect(
      getCompanyVendorSaveErrorKey(
        new HttpError("invalid vendor text", 400, {
          hint: "crm_company_vendor_text",
        }),
      ),
    ).toBe("crm.companies.vendor.dialog.text_refused");
    expect(getCompanyVendorSaveErrorKey(new TypeError("Failed to fetch"))).toBe(
      "crm.companies.vendor.dialog.save_error",
    );
  });
});
