import { userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { buildCompany, buildSale, StoryWrapper } from "@/test/StoryWrapper";
import type { Company } from "../types";

const PROVIDER = 1;
const RCM_FIRM = 2;
const REFUSAL =
  "Clear the vendor facts before changing this company to an RCM company.";

const createPicture = () =>
  new Promise<File>((resolve) => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    canvas.toBlob((blob) => resolve(new File([blob!], "new-logo.png")));
  });

const editCompany = async (company: Partial<Company>) => {
  const saved: Partial<Company>[] = [];
  const deleted: unknown[] = [];
  const screen = await render(
    <StoryWrapper
      data={{
        sales: [
          buildSale(),
          buildSale({ id: 7, first_name: "Test", last_name: "Manager" }),
        ],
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
        delete: async (_resource, { id, previousData }) => {
          deleted.push(id);
          return { data: previousData as any };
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
  // Changes are undoable, so the request leaves once its notification closes.
  const closeToast = (text: string) =>
    screen
      .getByRole("listitem")
      .filter({ hasText: text })
      .getByRole("button", { name: "Close toast" })
      .click();

  return {
    screen,
    select,
    choose: async (name: RegExp, option: string) => {
      await select(name).click();
      await screen.getByRole("option", { name: option, exact: true }).click();
    },
    save: () => screen.getByRole("button", { name: "Save company" }).click(),
    savedCompany: async () => {
      await closeToast("Element updated");
      await expect.poll(() => saved).toHaveLength(1);
      return saved[0];
    },
    deletedIds: async () => {
      await closeToast("Element deleted");
      await expect.poll(() => deleted).toHaveLength(1);
      return deleted;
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
  it("saves every editable company field", async () => {
    const { screen, select, choose, save, savedCompany } = await editCompany({
      company_type: "rcm",
    });
    const texts = {
      "Company name": "New Practice",
      Revenue: "$2M",
      "Tax Identifier": "12-3456789",
      Website: "https://new.example.com",
      "LinkedIn URL": "https://www.linkedin.com/company/new-practice",
      "Phone number": "(555) 010-0199",
      Address: "2 Test Street",
      City: "Denver",
      "Zip code": "80202",
      State: "CO",
      Country: "Canada",
      Description: "Four surgeons",
    };

    for (const [label, value] of Object.entries(texts)) {
      await screen
        .getByRole("textbox", { name: new RegExp(`^${label}`) })
        .fill(value);
    }
    await choose(/^Type/, "Provider");
    await choose(/^Sector/, "Health Care");
    await choose(/^Size/, "50-249 employees");
    await choose(/^Account manager/, "Test Manager");
    await screen
      .getByRole("group", { name: "Context links" })
      .getByRole("button", { name: "Add" })
      .click();
    await screen
      .getByRole("group", { name: "Context links" })
      .getByRole("textbox")
      .fill("https://news.example.com");
    await choose(/^Arrangement/, "Outside vendor");
    await screen.getByLabelText("Vendor name").fill("Test RCM Firm");
    await choose(/^Vendor type/, "RCM company");
    await select(/^Vendor in the CRM/).click();
    await screen.getByRole("option", { name: "Test RCM Firm" }).click();
    await screen.getByLabelText("Handles").fill("Billing");
    await screen.getByLabelText("What we know").fill("Contract ends in March");
    await screen.getByLabelText("How we learned it").fill("Told us on a call");
    await screen.getByRole("button", { name: "Change" }).click();
    await userEvent.upload(
      screen
        .getByRole("dialog")
        .element()
        .querySelector<HTMLInputElement>('input[type="file"]')!,
      await createPicture(),
    );
    await expect
      .poll(() => document.querySelector(".cropper-crop-box"))
      .not.toBeNull();
    await screen.getByRole("button", { name: "Update Image" }).click();
    await save();

    expect(await savedCompany()).toMatchObject({
      name: "New Practice",
      company_type: "provider",
      sector: "health-care",
      size: 250,
      revenue: "$2M",
      tax_identifier: "12-3456789",
      logo: {
        title: "new-logo.png",
        src: expect.stringMatching(/^data:image/),
      },
      website: "https://new.example.com",
      linkedin_url: "https://www.linkedin.com/company/new-practice",
      phone_number: "(555) 010-0199",
      address: "2 Test Street",
      city: "Denver",
      zipcode: "80202",
      state_abbr: "CO",
      country: "Canada",
      description: "Four surgeons",
      context_links: ["https://news.example.com"],
      sales_id: 7,
      vendor_arrangement: "outside_vendor",
      vendor_name: "Test RCM Firm",
      vendor_type: "rcm_company",
      vendor_company_id: RCM_FIRM,
      vendor_handles: "Billing",
      vendor_known: "Contract ends in March",
      vendor_source: "Told us on a call",
    });
  });

  it("deletes the company from the save bar", async () => {
    const { screen, deletedIds } = await editCompany({});

    await screen.getByRole("button", { name: "Delete company" }).click();

    expect(await deletedIds()).toEqual([PROVIDER]);
  });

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
    await expect
      .element(screen.getByRole("heading", { level: 1 }))
      .toHaveTextContent("New company");
    await expect
      .element(screen.getByRole("button", { name: "Delete company" }))
      .not.toBeInTheDocument();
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
