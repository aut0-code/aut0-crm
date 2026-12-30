import { useState } from "react";
import { render } from "vitest-browser-react";
import { StoryWrapper } from "@/test/StoryWrapper";
import type { Company } from "../types";
import type { ImportRow } from "./types";
import { useCompanyImport } from "./useCompanyImport";

const importRows = async (rows: ImportRow[]) => {
  const created: Partial<Company>[] = [];
  const ImportTrigger = () => {
    const processBatch = useCompanyImport();
    const [count, setCount] = useState<number | null>(null);
    return (
      <>
        <button onClick={async () => setCount(await processBatch(rows))}>
          import
        </button>
        {count != null && <p>{count} imported</p>}
      </>
    );
  };
  const screen = await render(
    <StoryWrapper
      dataProvider={{
        create: async (_resource, { data }) => {
          created.push(data as Partial<Company>);
          return { data: { ...data, id: created.length } as any };
        },
      }}
    >
      <ImportTrigger />
    </StoryWrapper>,
  );
  await screen.getByRole("button", { name: "import" }).click();
  return { screen, created };
};

describe("useCompanyImport", () => {
  it("imports type and vendor facts", async () => {
    const { screen, created } = await importRows([
      {
        name: "Test Practice",
        company_type: "Provider",
        vendor_arrangement: "Outside vendor",
        vendor_name: "Test Billing",
        vendor_type: "Billing company",
        vendor_handles: "Billing",
        vendor_known: "Contract ends in March",
        vendor_source: "Told us on a call",
      },
      { name: "Test RCM Firm", company_type: "rcm" },
      { name: "Test In House", vendor_arrangement: "in_house" },
    ]);

    await expect.element(screen.getByText("3 imported")).toBeVisible();
    expect(created).toMatchObject([
      {
        name: "Test Practice",
        company_type: "provider",
        vendor_arrangement: "outside_vendor",
        vendor_name: "Test Billing",
        vendor_type: "billing_company",
        vendor_handles: "Billing",
        vendor_known: "Contract ends in March",
        vendor_source: "Told us on a call",
      },
      { name: "Test RCM Firm", company_type: "rcm" },
      { name: "Test In House", vendor_arrangement: "in_house" },
    ]);
  });

  it("imports a CSV without the new columns as providers", async () => {
    const { screen, created } = await importRows([
      { name: "Acme", size: 50, city: "New York" },
      { name: "Globex", size: 250, city: "Chicago" },
    ]);

    await expect.element(screen.getByText("2 imported")).toBeVisible();
    expect(created.map(({ name }) => name)).toEqual(["Acme", "Globex"]);
    // The database makes a company without a type a provider.
    for (const company of created) {
      expect(company.company_type).toBeUndefined();
      expect(company.vendor_arrangement).toBeUndefined();
    }
  });

  it("refuses a row whose type or vendor choice is unknown and keeps the others", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    const { screen, created } = await importRows([
      { name: "Bad type", company_type: "clinic" },
      { name: "Bad arrangement", vendor_arrangement: "sometimes" },
      { name: "Good", company_type: "RCM company" },
    ]);

    await expect.element(screen.getByText("1 imported")).toBeVisible();
    expect(created.map(({ name }) => name)).toEqual(["Good"]);
  });
});
