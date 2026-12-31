import { HttpError, type DataProvider } from "ra-core";
import { render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";
import {
  buildCompany,
  buildSale,
  createCrmDb,
  StoryWrapper,
} from "@/test/StoryWrapper";

import { Dialog } from "@/components/ui/dialog";

import { i18nProvider } from "../providers/commons/i18nProvider";
import { createDataProvider } from "../providers/fakerest";
import type { Company } from "../types";
import { CurrentVendorDialogPanel } from "./CurrentVendorDialog";

const MERIDIAN: Partial<Company> = {
  vendor_arrangement: "outside_vendor",
  vendor_name: "Meridian Claims Law",
  vendor_type: "law_firm",
  vendor_handles: "NSA disputes",
  vendor_known: "Works on contingency.",
  vendor_source: "Learned on a call",
  vendor_learned_on: "2026-12-17",
  vendor_recorded_by: 0,
};
const HIDDEN_FIELDS = [
  "Type",
  "Handles",
  "What we know",
  "How we learned it",
  "Date",
];
const NOT_KNOWN = "We do not know who handles their billing or NSA disputes.";

const PATIENT_NOTE = "Patient MRN 4471 asked for an update";
const REFUSED = "Not saved: leave out patient and claim details.";

const openCompany = async (
  company: Partial<Company>,
  overrides: Partial<DataProvider> = {},
  searchGate?: Promise<void>,
) => {
  const dataProvider = createDataProvider({
    db: createCrmDb({
      sales: [buildSale()],
      companies: [
        buildCompany({ id: 1, name: "Summit Ortho", ...company }),
        buildCompany({ id: 2, name: "Pine Valley Clinic" }),
        buildCompany({ id: 8, name: "Clearpath RCM", company_type: "rcm" }),
        buildCompany({ id: 9, name: "Pinecrest Billing", company_type: "rcm" }),
      ],
    }),
    latency: 0,
    silent: true,
  });
  const screen = await render(
    <StoryWrapper
      dataProvider={{
        ...dataProvider,
        getList: async (resource, params) => {
          if (params.filter?.["name@ilike"]) await searchGate;
          return dataProvider.getList(resource, params);
        },
        ...overrides,
      }}
      initialEntries={["/companies/1/show"]}
    >
      {null}
    </StoryWrapper>,
  );
  const dialog = screen.getByRole("dialog", { name: "Current vendor" });
  const vendor = dialog.getByRole("combobox", { name: "Vendor" });
  return {
    screen,
    dialog,
    vendor,
    card: screen.getByRole("group", { name: "Current vendor" }),
    openEditor: async () => {
      await screen
        .getByRole("group", { name: "Current vendor" })
        .getByRole("button", { name: /^(Edit|Add what you know)$/ })
        .click();
      await expect.element(dialog).toBeVisible();
    },
    choose: async (name: string) => {
      await vendor.click();
      await page.getByRole("option", { name, exact: true }).click();
    },
    chooseType: async (name: string) => {
      await dialog.getByRole("combobox", { name: "Type" }).click();
      await page.getByRole("option", { name, exact: true }).click();
    },
    save: () => dialog.getByRole("button", { name: "Save" }).click(),
    recordElsewhere: async (data: Partial<Company>) => {
      const previousData = buildCompany({ id: 1 });
      await dataProvider.update("companies", { id: 1, data, previousData });
      window.dispatchEvent(new Event("visibilitychange"));
    },
    readCompany: async () =>
      (await dataProvider.getOne<Company>("companies", { id: 1 })).data,
  };
};

// The list opens before its search field takes the focus, and typing goes nowhere.
const isSearchFocused = () =>
  document.activeElement?.matches("input[cmdk-input]") ?? false;

const optionNames = () =>
  page
    .getByRole("option")
    .elements()
    .map(({ textContent }) => textContent);

describe("current vendor dialog", () => {
  beforeEach(() => page.viewport(1280, 800));

  it("opens with the recorded facts and drops the changes on Cancel", async () => {
    const { dialog, vendor, card, openEditor, choose, readCompany } =
      await openCompany(MERIDIAN);
    await openEditor();
    await expect.element(vendor).toHaveValue("Meridian Claims Law");
    await expect
      .element(dialog.getByLabelText("Type"))
      .toHaveTextContent("Law firm");
    await expect
      .element(dialog.getByLabelText("Handles"))
      .toHaveTextContent("NSA disputes");
    await expect
      .element(dialog.getByLabelText("What we know"))
      .toHaveValue("Works on contingency.");
    await expect
      .element(dialog.getByLabelText("How we learned it"))
      .toHaveTextContent("Learned on a call");
    await expect
      .element(dialog.getByLabelText("Date"))
      .toHaveValue("Dec 17, 2026");

    await choose("In house");
    for (const field of HIDDEN_FIELDS) {
      await expect
        .element(dialog.getByLabelText(field, { exact: true }))
        .not.toBeInTheDocument();
    }
    await vendor.click();
    await userEvent.keyboard("Northline");
    await expect.element(vendor).toHaveValue("Northline");
    await expect
      .element(dialog.getByLabelText("What we know"))
      .toHaveValue("Works on contingency.");
    await userEvent.keyboard("{Escape}");
    await dialog.getByRole("button", { name: "Cancel" }).click();

    await expect.element(dialog).not.toBeInTheDocument();
    await expect.element(card).toMatchTextContent("Meridian Claims Law");
    expect(await readCompany()).toMatchObject(MERIDIAN);
  });

  it("records In house, then Not known, and clears what they hide", async () => {
    const { dialog, card, openEditor, choose, save, readCompany } =
      await openCompany(MERIDIAN);
    await openEditor();
    await choose("In house");
    await save();
    await expect.element(dialog).not.toBeInTheDocument();
    await expect.element(card).toMatchTextContent("In house");
    await expect
      .poll(() => card.element().contains(document.activeElement))
      .toBe(true);
    expect(await readCompany()).toMatchObject({
      vendor_arrangement: "in_house",
      vendor_name: null,
      vendor_type: null,
      vendor_handles: null,
      vendor_known: null,
      vendor_source: null,
    });

    await openEditor();
    await choose("Not known");
    await save();

    await expect.element(card).toMatchTextContent(NOT_KNOWN);
    expect(await readCompany()).toMatchObject({
      vendor_arrangement: "not_known",
    });
  });

  it("links an RCM company from the suggestions", async () => {
    const {
      dialog,
      card,
      vendor,
      openEditor,
      choose,
      chooseType,
      save,
      ...rest
    } = await openCompany({});
    await openEditor();
    await vendor.click();
    await expect
      .poll(optionNames)
      .toEqual(["In house", "Not known", "Clearpath RCM", "Pinecrest Billing"]);

    await userEvent.keyboard("Pine");
    await expect.poll(optionNames).toEqual(["Pinecrest Billing"]);
    await choose("Pinecrest Billing");
    await chooseType("RCM company");
    await save();

    await expect.element(dialog).not.toBeInTheDocument();
    await expect
      .element(card.getByRole("link", { name: "Pinecrest Billing" }))
      .toHaveAttribute("href", "/companies/9/show");
    expect(await rest.readCompany()).toMatchObject({
      vendor_company_id: 9,
      vendor_name: null,
      vendor_type: "rcm_company",
    });
  });

  it("shows the name of a linked company, and drops the link once it is retyped", async () => {
    const { vendor, card, openEditor, readCompany } = await openCompany({
      vendor_arrangement: "outside_vendor",
      vendor_company_id: 8,
    });
    await openEditor();
    await expect.element(vendor).toHaveValue("Clearpath RCM");

    await vendor.fill("Clearpath Legal");
    await userEvent.keyboard("{Enter}");

    await expect.element(card).toMatchTextContent("Clearpath Legal");
    expect(await readCompany()).toMatchObject({
      vendor_company_id: null,
      vendor_name: "Clearpath Legal",
    });
  });

  it("accepts any name, and free text for what it handles", async () => {
    const { dialog, vendor, card, openEditor, save, readCompany } =
      await openCompany({});
    await openEditor();
    await vendor.fill("Northline");
    await expect
      .element(page.getByText(/^No RCM company has this name\./))
      .toBeVisible();

    await dialog.getByLabelText("Handles").click();
    await expect.poll(optionNames).toContain("Billing");
    await expect.poll(isSearchFocused).toBe(true);
    await userEvent.keyboard("Appeals only");
    await page.getByRole("option", { name: 'Use "Appeals only"' }).click();
    await dialog.getByLabelText("How we learned it").click();
    await page.getByRole("option", { name: "Email" }).click();
    await save();

    await expect.element(card).toMatchTextContent("Appeals onlyNorthline");
    expect(await readCompany()).toMatchObject({
      vendor_name: "Northline",
      vendor_company_id: null,
      vendor_handles: "Appeals only",
      vendor_source: "Email",
    });
  });

  it.each([
    { name: "suggestions", vendorName: "Clear", popup: /^Clearpath RCM$/ },
    {
      name: "note that no company matches",
      vendorName: "Northline",
      popup: /^No RCM company has this name\./,
    },
  ])(
    "closes the $name with Escape before the dialog",
    async ({ vendorName, popup }) => {
      const { dialog, vendor, openEditor } = await openCompany(MERIDIAN);
      await openEditor();
      await vendor.fill(vendorName);
      await expect.element(page.getByText(popup)).toBeVisible();

      await userEvent.keyboard("{Escape}");

      await expect.element(page.getByText(popup)).not.toBeInTheDocument();
      await expect.element(dialog).toHaveAttribute("data-open");
      await expect.element(vendor).toHaveValue(vendorName);
    },
  );

  it("offers no company from an earlier search while the next one loads", async () => {
    let finishSearch = () => {};
    const searchGate = new Promise<void>((resolve) => {
      finishSearch = resolve;
    });
    const { dialog, vendor, openEditor, save, readCompany } = await openCompany(
      {},
      {},
      searchGate,
    );
    await openEditor();
    await vendor.click();
    await expect.poll(optionNames).toContain("Clearpath RCM");

    await userEvent.keyboard("Pine");
    await expect.element(vendor).toHaveValue("Pine");
    expect(optionNames()).toEqual([]);
    await userEvent.keyboard("{ArrowDown}");
    finishSearch();
    await expect.poll(optionNames).toEqual(["Pinecrest Billing"]);
    await userEvent.keyboard("{ArrowDown}{Enter}");
    await expect.element(vendor).toHaveValue("Pinecrest Billing");
    await save();

    await expect.element(dialog).not.toBeInTheDocument();
    expect(await readCompany()).toMatchObject({ vendor_company_id: 9 });
  });

  it.each<{ name: string; recorded: Partial<Company> }>([
    { name: "an outside vendor", recorded: MERIDIAN },
    {
      name: "an outside vendor with no details",
      recorded: { vendor_arrangement: "outside_vendor" },
    },
    {
      name: "In house with notes",
      recorded: {
        vendor_arrangement: "in_house",
        vendor_handles: "Appeals",
        vendor_source: "Learned on a call",
      },
    },
    {
      name: "Not known with notes",
      recorded: {
        vendor_arrangement: "not_known",
        vendor_handles: "Appeals",
        vendor_source: "Learned on a call",
      },
    },
  ])("writes nothing when nothing changed on $name", async ({ recorded }) => {
    const update = vi.fn(() => Promise.reject(new Error("must not save")));
    const { dialog, openEditor, save } = await openCompany(recorded, {
      update,
    });
    await openEditor();

    await save();

    await expect.element(dialog).not.toBeInTheDocument();
    expect(update).not.toHaveBeenCalled();
  });

  it("leaves facts recorded elsewhere while an untouched dialog was open", async () => {
    const { screen, dialog, openEditor, recordElsewhere, save, readCompany } =
      await openCompany(MERIDIAN);
    await openEditor();
    await recordElsewhere({ vendor_name: "Northline" });
    await expect.element(screen.getByText("Northline")).toBeInTheDocument();

    await save();

    await expect.element(dialog).not.toBeInTheDocument();
    expect(await readCompany()).toMatchObject({
      ...MERIDIAN,
      vendor_name: "Northline",
    });
  });

  it.each([
    {
      name: "refused text",
      error: new HttpError("invalid vendor text", 400, {
        hint: "crm_company_vendor_text",
      }),
      message: REFUSED,
    },
    {
      name: "a lost connection",
      error: new TypeError("Failed to fetch"),
      message: "The current vendor could not be saved. Try again.",
    },
  ])("keeps what was typed after $name", async ({ error, message }) => {
    const { dialog, vendor, openEditor, save } = await openCompany(MERIDIAN, {
      update: () => Promise.reject(error),
    });
    const known = dialog.getByLabelText("What we know");
    await openEditor();
    await vendor.fill("Northline");
    await known.fill("Asked for Synthetic Person");

    await save();

    await expect.element(dialog.getByRole("alert")).toHaveTextContent(message);
    await expect.element(vendor).toHaveValue("Northline");
    await expect.element(known).toHaveValue("Asked for Synthetic Person");
  });

  it("refuses patient details under their own field and sends nothing", async () => {
    const update = vi.fn(() => Promise.reject(new Error("must not save")));
    const { dialog, card, openEditor, save, readCompany } = await openCompany(
      MERIDIAN,
      { update },
    );
    const known = dialog.getByLabelText("What we know");
    await openEditor();
    await known.fill(PATIENT_NOTE);

    await save();

    await expect.element(known).toHaveAccessibleDescription(REFUSED);
    await expect.element(known).toBeInvalid();
    await expect.element(known).toHaveFocus();
    await expect.element(known).toHaveValue(PATIENT_NOTE);
    expect(dialog.getByText(REFUSED).elements()).toHaveLength(1);
    expect(update).not.toHaveBeenCalled();

    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect.element(card).toMatchTextContent("Works on contingency.");
    expect(await readCompany()).toMatchObject(MERIDIAN);
  });

  it("refuses every field that needs it, and clears each once it is edited", async () => {
    const { dialog, vendor, openEditor, save, readCompany } = await openCompany(
      {},
    );
    const fields = [
      vendor,
      ...["Handles", "What we know", "How we learned it"].map((label) =>
        dialog.getByLabelText(label),
      ),
    ];
    const [, handles, known, source] = fields;
    const useText = async (field: typeof vendor, text: string) => {
      await field.click();
      await expect.poll(isSearchFocused).toBe(true);
      await userEvent.keyboard(text);
      await page.getByRole("option", { name: `Use "${text}"` }).click();
    };
    await openEditor();
    await vendor.fill("Claim id");
    await useText(handles, "Denial 20261234");
    await known.fill(PATIENT_NOTE);
    await useText(source, "See attached");

    await save();

    for (const field of fields) {
      await expect.element(field).toHaveAccessibleDescription(REFUSED);
    }
    await expect.element(vendor).toHaveFocus();

    await vendor.fill("Northline");
    await expect.element(vendor).not.toHaveAccessibleDescription();
    await useText(handles, "Appeals only");
    await expect.element(handles).not.toHaveAccessibleDescription();
    await expect.element(source).toHaveAccessibleDescription(REFUSED);
    await known.fill("Slow updates");
    await useText(source, "A colleague");
    await save();

    await expect.element(dialog).not.toBeInTheDocument();
    expect(await readCompany()).toMatchObject({
      vendor_name: "Northline",
      vendor_handles: "Appeals only",
      vendor_known: "Slow updates",
      vendor_source: "A colleague",
    });
  });

  it("saves In house after a refused note", async () => {
    const { dialog, vendor, openEditor, choose, save, readCompany } =
      await openCompany(MERIDIAN);
    const known = dialog.getByLabelText("What we know");
    await openEditor();
    await known.fill(PATIENT_NOTE);
    await save();
    await expect.element(known).toBeInvalid();

    await choose("In house");
    await vendor.fill("Northline");
    await expect.element(known).toHaveValue(PATIENT_NOTE);
    await expect.element(known).not.toHaveAccessibleDescription();
    await vendor.fill("In house");
    await page.getByRole("option", { name: "In house" }).click();
    await save();

    await expect.element(dialog).not.toBeInTheDocument();
    expect(await readCompany()).toMatchObject({
      vendor_arrangement: "in_house",
      vendor_known: null,
    });
  });

  it("replaces an earlier save error with the refusal", async () => {
    const { dialog, openEditor, save } = await openCompany(MERIDIAN, {
      update: () => Promise.reject(new TypeError("Failed to fetch")),
    });
    const known = dialog.getByLabelText("What we know");
    await openEditor();
    await known.fill("Slow updates");
    await save();
    await expect.element(dialog.getByRole("alert")).toBeVisible();

    await known.fill(PATIENT_NOTE);
    await save();

    await expect.element(known).toHaveAccessibleDescription(REFUSED);
    await expect.element(dialog.getByRole("alert")).not.toBeInTheDocument();
  });

  it("words the refusal in French", async () => {
    const onSave = vi.fn();
    onTestFinished(async () => {
      await i18nProvider.changeLocale("en");
    });
    await i18nProvider.changeLocale("fr");
    const screen = await render(
      <StoryWrapper i18nProvider={i18nProvider}>
        <Dialog>
          <CurrentVendorDialogPanel
            company={buildCompany({ ...MERIDIAN, vendor_known: PATIENT_NOTE })}
            onCancel={() => {}}
            onSave={onSave}
          />
        </Dialog>
      </StoryWrapper>,
    );

    await screen.getByRole("button", { name: "Enregistrer" }).click();

    await expect
      .element(screen.getByRole("textbox", { name: "Ce que nous savons" }))
      .toHaveAccessibleDescription(
        "Non enregistré : retirez les détails de patient et de dossier.",
      );
    expect(onSave).not.toHaveBeenCalled();
  });
});
