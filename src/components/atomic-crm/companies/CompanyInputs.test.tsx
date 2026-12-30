import { render } from "vitest-browser-react";
import { buildCompany, StoryWrapper } from "@/test/StoryWrapper";
import type { Company } from "../types";

const PROVIDER = 1;
const RCM_FIRM = 2;
const REFUSAL =
  "Clear the vendor facts before changing this company to an RCM company.";

const editCompany = async (company: Partial<Company>) => {
  const saved: Partial<Company>[] = [];
  const screen = await render(
    <StoryWrapper
      data={{
        companies: [
          buildCompany({ id: PROVIDER, name: "Test Practice", ...company }),
          buildCompany({
            id: RCM_FIRM,
            name: "Test RCM Firm",
            company_type: "rcm",
          }),
          buildCompany({
            id: 3,
            name: "Other Practice",
            company_type: "provider",
          }),
        ],
      }}
      dataProvider={{
        update: async (_resource, { id, data, previousData }) => {
          saved.push(data);
          return { data: { ...previousData, ...data, id } as any };
        },
      }}
      initialEntries={[`/companies/${PROVIDER}`]}
    >
      {null}
    </StoryWrapper>,
  );
  await expect
    .element(screen.getByRole("textbox", { name: /^Company name/ }))
    .toHaveValue("Test Practice");
  const select = (name: RegExp) => screen.getByRole("combobox", { name });

  return {
    screen,
    select,
    choose: async (name: RegExp, option: string) => {
      await select(name).click();
      await screen.getByRole("option", { name: option, exact: true }).click();
    },
    save: () => screen.getByRole("button", { name: "Save" }).click(),
    // Saving is undoable, so the update leaves once its notification closes.
    savedCompany: async () => {
      await screen
        .getByRole("listitem")
        .filter({ hasText: "Element updated" })
        .getByRole("button", { name: "Close toast" })
        .click();
      await expect.poll(() => saved).toHaveLength(1);
      return saved[0];
    },
  };
};

const outsideVendor: Partial<Company> = {
  company_type: "provider",
  vendor_arrangement: "outside_vendor",
  vendor_name: "Test Claims Law",
  vendor_type: "law_firm",
  vendor_company_id: null,
  vendor_handles: "Appeals",
  vendor_known: null,
  vendor_source: null,
  vendor_learned_on: "2026-12-15",
  vendor_recorded_by: 0,
};

describe("CompanyInputs", () => {
  it("saves a provider's vendor facts", async () => {
    const { screen, select, choose, save, savedCompany } = await editCompany({
      company_type: "provider",
    });
    await expect.element(select(/^Type/)).toHaveTextContent("Provider");
    await expect
      .element(screen.getByLabelText("Vendor name"))
      .not.toBeInTheDocument();

    await choose(/^Arrangement/, "Outside vendor");
    await screen.getByLabelText("Vendor name").fill("Test RCM Firm");
    await choose(/^Vendor type/, "RCM company");
    await select(/^Vendor in the CRM/).click();
    await expect
      .element(screen.getByRole("option", { name: "Test RCM Firm" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("option", { name: "Other Practice" }))
      .not.toBeInTheDocument();
    await screen.getByRole("option", { name: "Test RCM Firm" }).click();
    await screen.getByLabelText("Handles").fill("Billing");
    await screen.getByLabelText("What we know").fill("Contract ends in March");
    await screen.getByLabelText("How we learned it").fill("Told us on a call");
    await save();

    const company = await savedCompany();
    expect(company).toMatchObject({
      company_type: "provider",
      vendor_arrangement: "outside_vendor",
      vendor_name: "Test RCM Firm",
      vendor_type: "rcm_company",
      vendor_company_id: RCM_FIRM,
      vendor_handles: "Billing",
      vendor_known: "Contract ends in March",
      vendor_source: "Told us on a call",
    });
    expect(company).not.toHaveProperty("vendor_learned_on");
    expect(company).not.toHaveProperty("vendor_recorded_by");
  });

  it("asks to clear vendor facts before switching to RCM company", async () => {
    const { screen, choose, save, savedCompany } =
      await editCompany(outsideVendor);
    await expect
      .element(screen.getByText("Learned on December 15, 2026 by Jane Doe"))
      .toBeVisible();

    await choose(/^Type/, "RCM company");
    await save();

    const refusal = screen.getByText(REFUSAL);
    await expect.element(refusal).toBeVisible();
    await expect
      .element(screen.getByLabelText("Vendor name"))
      .toHaveValue("Test Claims Law");

    await screen.getByRole("button", { name: "Clear vendor facts" }).click();
    await expect.element(refusal).not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("heading", { name: "Current vendor" }))
      .not.toBeInTheDocument();
    await save();

    expect(await savedCompany()).toMatchObject({
      company_type: "rcm",
      vendor_arrangement: null,
      vendor_name: null,
      vendor_type: null,
      vendor_handles: null,
    });
  });

  it("shows no vendor facts on an RCM company", async () => {
    const { screen, select } = await editCompany({ company_type: "rcm" });

    await expect.element(select(/^Type/)).toHaveTextContent("RCM company");
    await expect
      .element(screen.getByRole("heading", { name: "Current vendor" }))
      .not.toBeInTheDocument();
  });

  it("creates a company as a provider by default", async () => {
    const created: Partial<Company>[] = [];
    const screen = await render(
      <StoryWrapper
        dataProvider={{
          create: async (_resource, { data }) => {
            created.push(data as Partial<Company>);
            return { data: { ...data, id: 9 } as any };
          },
        }}
        initialEntries={["/companies/create"]}
      >
        {null}
      </StoryWrapper>,
    );

    await screen
      .getByRole("textbox", { name: /^Company name/ })
      .fill("New Practice");
    await screen.getByRole("button", { name: "Create Company" }).click();

    await expect.poll(() => created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      name: "New Practice",
      company_type: "provider",
      vendor_arrangement: null,
    });
  });

  it("drops the vendor's name and type once the work is done in house", async () => {
    const { screen, choose, save, savedCompany } =
      await editCompany(outsideVendor);

    await choose(/^Arrangement/, "In house");
    await expect
      .element(screen.getByLabelText("Vendor name"))
      .not.toBeInTheDocument();
    await save();

    expect(await savedCompany()).toMatchObject({
      vendor_arrangement: "in_house",
      vendor_name: null,
      vendor_type: null,
      vendor_company_id: null,
      vendor_handles: "Appeals",
    });
  });
});
