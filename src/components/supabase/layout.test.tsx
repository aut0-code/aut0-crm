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

const REMOVED_COPY = [
  "Every draft waits for a person to say yes.",
  "Drafts, replies, follow-ups and agreements for the providers aut0 works with.",
  "Chaque brouillon attend l’accord d’une personne.",
  "Brouillons, réponses, relances et contrats pour les prestataires avec lesquels aut0 travaille.",
];

describe("Layout", () => {
  afterEach(async () => {
    await i18nProvider.changeLocale("en");
  });

  it.each(["en", "fr"] as const)(
    "shows the page content beside a brand panel without text in %s",
    async (locale) => {
      const screen = await renderLayout(locale);

      await expect.element(screen.getByText("Page content")).toBeVisible();
      for (const copy of REMOVED_COPY)
        expect(screen.getByText(copy).query()).toBeNull();
      const panel = screen.container.querySelector(
        '[data-region="brand-panel"]',
      );
      expect(panel).toHaveClass("bg-brand-panel-gradient");
      expect(panel).toBeEmptyDOMElement();
    },
  );
});
