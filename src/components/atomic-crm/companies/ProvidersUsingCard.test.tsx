import { render } from "vitest-browser-react";

import { buildCompany, createCrmDb, StoryWrapper } from "@/test/StoryWrapper";
import { createDataProvider } from "../providers/fakerest";
import { i18nProvider } from "../providers/commons/i18nProvider";
import type { Company } from "../types";
import { ProvidersUsingCard } from "./ProvidersUsingCard";

const QUERY_RETRIES_TIMEOUT_MS = 20000;

const clearpath = buildCompany({
  id: 9,
  name: "Clearpath RCM",
  company_type: "rcm",
});

const buildProvider = (overrides: Partial<Company>) =>
  buildCompany({
    vendor_arrangement: "outside_vendor",
    vendor_name: clearpath.name,
    vendor_type: "rcm_company",
    vendor_company_id: clearpath.id,
    ...overrides,
  });

const lakeside = buildProvider({
  id: 1,
  name: "Lakeside Emergency Group",
  vendor_source: "Named on their website",
  vendor_learned_on: "2026-12-11",
});
const bayline = buildProvider({
  id: 2,
  name: "Bayline Surgical",
  vendor_source: "Told us on a call",
  vendor_learned_on: "2026-12-15",
  vendor_recorded_by: 0,
});

const buildProviders = (count: number) =>
  Array.from({ length: count }, (_, index) =>
    buildProvider({
      id: index + 1,
      name: `Practice ${index + 1}`,
      vendor_learned_on: `2026-12-${20 - index}`,
    }),
  );

const renderCard = (
  companies: Company[],
  {
    company = clearpath,
    ...props
  }: { company?: Company } & Partial<Parameters<typeof StoryWrapper>[0]> = {},
) =>
  render(
    <StoryWrapper data={{ companies: [clearpath, ...companies] }} {...props}>
      <ProvidersUsingCard company={company} />
      <p>Rest of the page</p>
    </StoryWrapper>,
  );

const cardText = () =>
  document.querySelector('[data-region="providers-using"]')?.textContent;

describe("ProvidersUsingCard", () => {
  beforeEach(() => {
    vi.setSystemTime(new Date("2026-12-30T15:05:00.000Z"));
    return async () => {
      vi.useRealTimers();
      await i18nProvider.changeLocale("en");
    };
  });

  it("lists the providers whose vendor is this company and how we learned it, newest first", async () => {
    const screen = await renderCard([lakeside, bayline]);

    await expect
      .poll(cardText)
      .toBe(
        "Providers we think use them" +
          "BSBayline SurgicalTold us on a call, Dec 15" +
          "LELakeside Emergency GroupNamed on their website, Dec 11" +
          "Taken from what we recorded on each provider. It does not change this company or its deals.",
      );
    await expect
      .element(screen.getByRole("link", { name: /Bayline Surgical/ }))
      .toHaveAttribute("href", "/companies/2/show");
    await expect
      .element(screen.getByRole("button", { name: "Show all" }))
      .not.toBeInTheDocument();
  });

  it("sorts providers learned on the same day by name, and those without a date last", async () => {
    const screen = await renderCard([
      buildProvider({ id: 1, name: "Undated" }),
      buildProvider({ id: 2, name: "Zeta", vendor_learned_on: "2026-12-11" }),
      buildProvider({ id: 3, name: "Alpha", vendor_learned_on: "2026-12-11" }),
    ]);

    await expect.element(screen.getByRole("link")).toHaveLength(3);
    expect(
      screen
        .getByRole("link")
        .elements()
        .map((link) => link.getAttribute("href")),
    ).toEqual(["/companies/3/show", "/companies/2/show", "/companies/1/show"]);
  });

  it("leaves out companies that are not recorded as providers using this one", async () => {
    const screen = await renderCard([
      bayline,
      buildProvider({ id: 3, name: "Same name", vendor_company_id: null }),
      buildCompany({ id: 8, name: "Other RCM", company_type: "rcm" }),
      buildProvider({ id: 4, name: "Other vendor", vendor_company_id: 8 }),
      buildProvider({ id: 5, name: "RCM on RCM", company_type: "rcm" }),
    ]);

    await expect
      .element(screen.getByRole("link", { name: /Bayline Surgical/ }))
      .toBeVisible();
    expect(screen.getByRole("link").elements()).toHaveLength(1);
  });

  it("shows no card when no provider uses the company", async () => {
    const screen = await renderCard([buildCompany({ id: 1 })]);

    await expect.element(screen.getByText("Rest of the page")).toBeVisible();
    await expect.poll(cardText).toBeUndefined();
  });

  it("shows no card on a provider", async () => {
    const getList = vi.fn(async () => ({ data: [], total: 0 }));
    const screen = await renderCard([], {
      company: buildCompany({ id: 1 }),
      dataProvider: { getList },
    });

    await expect.element(screen.getByText("Rest of the page")).toBeVisible();
    expect(cardText()).toBeUndefined();
    expect(getList).not.toHaveBeenCalledWith("companies", expect.anything());
  });

  it("shows the first five providers, then all of them", async () => {
    const screen = await renderCard(buildProviders(7));
    await expect.element(screen.getByRole("link")).toHaveLength(5);

    await screen.getByRole("button", { name: "Show all" }).click();

    await expect.element(screen.getByRole("link")).toHaveLength(7);
    await expect
      .element(screen.getByRole("button", { name: "Show all" }))
      .not.toBeInTheDocument();
    await expect.element(screen.getByRole("list")).toHaveFocus();
  });

  it("shows exactly five providers without offering more", async () => {
    const screen = await renderCard(buildProviders(5));

    await expect.element(screen.getByRole("link")).toHaveLength(5);
    await expect
      .element(screen.getByRole("button", { name: "Show all" }))
      .not.toBeInTheDocument();
  });

  it(
    "shows that the providers are loading, then lets the user retry a failure",
    { timeout: 30000 },
    async () => {
      let isFailing = true;
      const provider = createDataProvider({
        db: createCrmDb({ companies: [clearpath, bayline] }),
        silent: true,
      });
      const screen = await renderCard([], {
        dataProvider: {
          getList: async (resource, params) => {
            if (isFailing && resource === "companies") throw new Error("raw");
            return provider.getList(resource, params);
          },
        },
      });
      await expect
        .element(
          screen.getByRole("status", { name: "Loading...", exact: true }),
        )
        .toBeVisible();
      await expect
        .element(
          screen
            .getByRole("alert")
            .filter({ hasText: "Companies could not be loaded." }),
          { timeout: QUERY_RETRIES_TIMEOUT_MS },
        )
        .toBeVisible();

      isFailing = false;
      await screen.getByRole("button", { name: "Retry" }).click();

      await expect
        .element(screen.getByRole("link", { name: /Bayline Surgical/ }))
        .toBeVisible();
      await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
    },
  );

  it("speaks French", async () => {
    await i18nProvider.changeLocale("fr");
    const screen = await renderCard([bayline, ...buildProviders(6).slice(2)], {
      i18nProvider,
    });

    await expect
      .poll(cardText)
      .toMatch(
        /^Prestataires de soins qui, selon nous, font appel à eux.*Told us on a call, 15 déc\..*Informations notées sur chaque prestataire de soins\. Cela ne change ni cette entreprise ni ses affaires\.$/,
      );
    await expect
      .element(screen.getByRole("link", { name: /Bayline Surgical/ }))
      .toBeVisible();
  });
});
