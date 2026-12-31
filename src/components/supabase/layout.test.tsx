import { CoreAdminContext, memoryStore, TestMemoryRouter } from "ra-core";
import { afterEach, describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";

import { i18nProvider } from "@/components/atomic-crm/providers/commons/i18nProvider";

import { Layout } from "./layout";

const renderLayout = async (locale: "en" | "fr") => {
  await i18nProvider.changeLocale(locale);
  return render(
    <TestMemoryRouter>
      <CoreAdminContext i18nProvider={i18nProvider} store={memoryStore()}>
        <Layout>
          <p>Page content</p>
        </Layout>
      </CoreAdminContext>
    </TestMemoryRouter>,
  );
};

describe("Layout", () => {
  afterEach(async () => {
    await i18nProvider.changeLocale("en");
  });

  it.each([
    {
      locale: "en" as const,
      headline: "Every draft waits for a person to say yes.",
      body: "Drafts, replies, follow-ups and agreements for the providers aut0 works with.",
    },
    {
      locale: "fr" as const,
      headline: "Chaque brouillon attend l’accord d’une personne.",
      body: "Brouillons, réponses, relances et contrats pour les prestataires avec lesquels aut0 travaille.",
    },
  ])(
    "shows the brand panel copy beside the page content in $locale",
    async ({ locale, headline, body }) => {
      const screen = await renderLayout(locale);

      await expect.element(screen.getByText("Page content")).toBeVisible();
      await expect.element(screen.getByText(headline)).toBeVisible();
      await expect.element(screen.getByText(body)).toBeVisible();
    },
  );
});
