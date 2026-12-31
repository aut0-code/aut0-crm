import type { ReactNode } from "react";
import { memoryStore } from "ra-core";
import { describe, expect, it } from "vitest";
import { page } from "vitest/browser";
import { render, type RenderResult } from "vitest-browser-react";
import { StoryWrapper } from "@/test/StoryWrapper";

import { MobileDashboard } from "../dashboard/MobileDashboard";
import { Sidebar } from "../layout/Sidebar";
import { LoginPage } from "../login/LoginPage";
import {
  CONFIGURATION_STORE_KEY,
  useConfigurationContext,
  type ConfigurationContextValue,
} from "./ConfigurationContext";
import { defaultConfiguration } from "./defaultConfiguration";
import { useConfigurationLoader } from "./useConfigurationLoader";

// The opening of the stock logos, as a production build inlined them before the
// rebrand.
const inheritedLogo = (fill: string) =>
  `data:image/svg+xml,%3csvg%20width='800'%20height='800'%20viewBox='0%200%20800%20800'%20fill='none'%20xmlns='http://www.w3.org/2000/svg'%3e%3cg%20clip-path='url(%23clip0_112_17)'%3e%3cpath%20fill-rule='evenodd'%20clip-rule='evenodd'%20d='M67.9739%2068.5032C74.278%20288.546%2097.2991%20438.258%20108.22%20486.25Z'%20fill='${fill}'/%3e%3c/g%3e%3c/svg%3e`;

const previousMonogramLogo = (fill: string) =>
  `data:image/svg+xml,%3csvg%20xmlns='http://www.w3.org/2000/svg'%20width='32'%20height='32'%20viewBox='0%200%2032%2032'%3e%3cmask%20id='a0'%3e%3cpath%20fill='%23fff'%20d='M0%200h32v32H0z'/%3e%3cpath%20fill='none'%20stroke='%23000'%20stroke-width='3'%20d='M14.5%2010.5v12M14.5%2016.5a4.25%204.5%200%201%200-8.5%200a4.25%204.5%200%201%200%208.5%200M26%2016a3.75%206%200%201%200-7.5%200a3.75%206%200%201%200%207.5%200'/%3e%3c/mask%3e%3cpath%20fill='${fill}'%20mask='url(%23a0)'%20d='M7%200h18a7%207%200%200%201%207%207v18a7%207%200%200%201-7%207H7a7%207%200%200%201-7-7V7a7%207%200%200%201%207-7z'/%3e%3c/svg%3e`;

const customLogo = (fill: string) =>
  `data:image/svg+xml,%3csvg%20xmlns='http://www.w3.org/2000/svg'%20viewBox='0%200%208%208'%3e%3cpath%20fill='${fill}'%20d='M0%200h8v8H0z'/%3e%3c/svg%3e`;

const inheritedConfiguration: ConfigurationContextValue = {
  ...defaultConfiguration,
  title: "Atomic CRM",
  darkModeLogo: inheritedLogo("white"),
  lightModeLogo: inheritedLogo("black"),
};

type Viewport = [width: number, height: number];

const DESKTOP: Viewport = [1280, 800];
const MOBILE: Viewport = [390, 844];

const renderWithCachedConfiguration = (
  children: ReactNode,
  cached: ConfigurationContextValue,
) =>
  render(
    <StoryWrapper store={memoryStore({ [CONFIGURATION_STORE_KEY]: cached })}>
      {children}
    </StoryWrapper>,
  );

const getLogoSources = () =>
  [...document.querySelectorAll("img")].map((img) => img.getAttribute("src"));

const BRAND_NAME = /^(Atomic|aut0) CRM$/;

const getVisibleLogoNames = () =>
  [...document.querySelectorAll("img")]
    .filter((img) => BRAND_NAME.test(img.alt) && img.checkVisibility())
    .map((img) => img.alt);

const getVisibleBrands = (screen: RenderResult) => [
  ...screen
    .getByText(BRAND_NAME)
    .elements()
    .filter((element) => element.checkVisibility())
    .map((element) => element.textContent),
  ...screen
    .getByRole("link", { name: BRAND_NAME })
    .elements()
    .map((element) => element.getAttribute("aria-label")),
];

const Currency = () => <p>Currency {useConfigurationContext().currency}</p>;

const WorkspaceSidebar = () => {
  useConfigurationLoader();
  return (
    <>
      <Sidebar />
      <Currency />
    </>
  );
};

const BOTH_LOGOS = [
  defaultConfiguration.darkModeLogo,
  defaultConfiguration.lightModeLogo,
];

describe("inherited stock branding", () => {
  it.each([
    {
      screenName: "desktop sidebar",
      viewport: DESKTOP,
      children: <Sidebar />,
      titles: ["aut0 CRM"],
      logos: [defaultConfiguration.darkModeLogo],
    },
    {
      screenName: "mobile dashboard",
      viewport: MOBILE,
      children: <MobileDashboard />,
      titles: ["aut0 CRM"],
      logos: [defaultConfiguration.darkModeLogo],
    },
    // The sign-in design shows the logo without the title beside it.
    {
      screenName: "desktop login",
      viewport: DESKTOP,
      children: <LoginPage />,
      titles: [],
      logos: BOTH_LOGOS,
    },
    {
      screenName: "mobile login",
      viewport: MOBILE,
      children: <LoginPage />,
      titles: [],
      logos: BOTH_LOGOS,
    },
  ])(
    "shows the aut0 brand on the $screenName when the browser cached the old defaults",
    async ({ viewport, children, titles, logos }) => {
      await page.viewport(...viewport);

      const screen = await renderWithCachedConfiguration(
        children,
        inheritedConfiguration,
      );

      await expect.poll(getVisibleLogoNames).toEqual(["aut0 CRM"]);
      expect(getVisibleBrands(screen)).toEqual(titles);
      const shown = getLogoSources();
      expect(shown).toEqual(expect.arrayContaining(logos));
      expect(shown).not.toContain(inheritedConfiguration.darkModeLogo);
      expect(shown).not.toContain(inheritedConfiguration.lightModeLogo);
    },
  );

  it("shows the aut0 logos when the browser cached the a0 monogram", async () => {
    await page.viewport(...MOBILE);

    await renderWithCachedConfiguration(<LoginPage />, {
      ...defaultConfiguration,
      darkModeLogo: previousMonogramLogo("%23fff"),
      lightModeLogo: previousMonogramLogo("%2314213d"),
    });

    await expect
      .poll(getLogoSources)
      .toEqual(expect.arrayContaining(BOTH_LOGOS));
  });

  it("shows the aut0 brand and keeps other settings when the workspace saved the old defaults", async () => {
    await page.viewport(...DESKTOP);

    const screen = await render(
      <StoryWrapper
        data={{
          configuration: [
            { id: 1, config: { ...inheritedConfiguration, currency: "EUR" } },
          ],
        }}
      >
        <WorkspaceSidebar />
      </StoryWrapper>,
    );

    await expect.element(screen.getByText("Currency EUR")).toBeVisible();
    await expect.poll(() => getVisibleBrands(screen)).toEqual(["aut0 CRM"]);
    expect(getLogoSources()).not.toContain(inheritedConfiguration.darkModeLogo);
  });

  it.each([
    {
      customized: "title and logos",
      cached: {
        title: "Atomic CRM for Avery Practice",
        darkModeLogo: customLogo("white"),
        lightModeLogo: customLogo("black"),
      },
      shown: {
        title: "Atomic CRM for Avery Practice",
        logo: customLogo("white"),
      },
    },
    {
      customized: "title only",
      cached: { title: "Avery Practice" },
      shown: {
        title: "Avery Practice",
        logo: defaultConfiguration.darkModeLogo,
      },
    },
    {
      customized: "logos only",
      cached: {
        darkModeLogo: customLogo("white"),
        lightModeLogo: customLogo("black"),
      },
      shown: {
        title: "aut0 CRM",
        logo: customLogo("white"),
      },
    },
  ])(
    "keeps a deliberate workspace customization: $customized",
    async ({ cached, shown }) => {
      await page.viewport(...MOBILE);

      const screen = await renderWithCachedConfiguration(<MobileDashboard />, {
        ...inheritedConfiguration,
        ...cached,
      });

      await expect
        .element(screen.getByRole("heading", { level: 1 }))
        .toHaveTextContent(shown.title);
      expect(getLogoSources()).toEqual([shown.logo]);
    },
  );

  it.each([
    { title: "aut0 CRM", isShown: false },
    { title: "Avery Practice", isShown: true },
  ])(
    "shows the title $title beside the phone logo: $isShown",
    async ({ title, isShown }) => {
      await page.viewport(...MOBILE);

      const screen = await renderWithCachedConfiguration(<MobileDashboard />, {
        ...defaultConfiguration,
        title,
      });

      const heading = screen.getByRole("heading", { level: 1, name: title });
      await expect.element(heading).toBeInTheDocument();
      const { width } = heading.element().getBoundingClientRect();
      expect(width > 1).toBe(isShown);
    },
  );

  it.each(["Avery Practice", "Wolfeschlegelsteinhausenbergerdorff Practice"])(
    "shows the customized title %s and logo in the desktop sidebar",
    async (title) => {
      await page.viewport(...DESKTOP);

      const screen = await renderWithCachedConfiguration(<Sidebar />, {
        ...defaultConfiguration,
        title,
        darkModeLogo: customLogo("white"),
      });

      const home = screen.getByRole("link", { name: title });
      await expect.element(home.getByText(title)).toBeVisible();
      expect(getLogoSources()).toContain(customLogo("white"));
      const { scrollWidth, clientWidth } = home.element();
      expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
    },
  );

  it("shows CRM next to the logo in the desktop sidebar for the stock title", async () => {
    await page.viewport(...DESKTOP);

    const screen = await renderWithCachedConfiguration(
      <Sidebar />,
      defaultConfiguration,
    );

    const home = screen.getByRole("link", { name: "aut0 CRM" });
    await expect.element(home.getByText("CRM", { exact: true })).toBeVisible();
  });
});
