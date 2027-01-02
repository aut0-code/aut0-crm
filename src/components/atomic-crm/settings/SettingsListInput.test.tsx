import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import { createCrmDb, StoryWrapper } from "@/test/StoryWrapper";
import { createDataProvider } from "../providers/fakerest";
import { defaultConfiguration } from "../root/defaultConfiguration";
import { SettingsPage } from "./SettingsPage";

const renderSettings = async () => {
  await page.viewport(1280, 800);
  const dataProvider = createDataProvider({
    db: createCrmDb({
      configuration: [
        {
          id: 1,
          config: {
            ...defaultConfiguration,
            companySectors: [
              { value: "billing", label: "Billing" },
              { value: "surgery", label: "Surgery" },
            ],
          },
        },
      ],
    }),
    latency: 0,
    silent: true,
  });
  const screen = await render(
    <StoryWrapper dataProvider={dataProvider}>
      <SettingsPage />
    </StoryWrapper>,
  );
  const readConfig = async () =>
    (await dataProvider.getOne("configuration", { id: 1 })).data.config;
  return { screen, readConfig };
};

it("saves a sector list after removing one sector and adding another", async () => {
  const { screen, readConfig } = await renderSettings();
  const sectors = screen.getByRole("group", { name: "Sectors" });
  await expect
    .element(sectors.getByRole("textbox").first())
    .toHaveValue("Billing");

  await sectors.getByRole("button", { name: "Remove" }).first().click();
  await sectors.getByRole("button", { name: "Add" }).click();
  await sectors.getByRole("textbox").last().fill("Pain medicine");
  await screen.getByRole("button", { name: "Save" }).click();

  await expect
    .poll(async () => (await readConfig()).companySectors)
    .toEqual([
      { value: "surgery", label: "Surgery" },
      { value: "pain-medicine", label: "Pain medicine" },
    ]);
});

it("saves another currency and offers no way to leave it empty", async () => {
  const { screen, readConfig } = await renderSettings();
  const currency = screen.getByRole("combobox", { name: "Currency" });
  await expect.element(currency).toMatchTextContent("USD");
  expect(
    screen.getByRole("button", { name: "Clear value" }).all(),
  ).toHaveLength(0);

  await currency.click();
  await screen.getByRole("option", { name: /^EUR/ }).click();
  await screen.getByRole("button", { name: "Save" }).click();

  await expect.poll(async () => (await readConfig()).currency).toBe("EUR");
});

it("stores a new stage selected before its first save under its real ID", async () => {
  const { screen, readConfig } = await renderSettings();
  const stages = screen.getByRole("group", { name: "Stages" });
  await expect.element(stages.getByRole("textbox").first()).toBeVisible();

  await stages.getByRole("button", { name: "Add" }).click();
  await stages.getByRole("textbox").last().fill("Site review");
  await screen.getByRole("button", { name: "Site review" }).click();
  await screen.getByRole("button", { name: "Save" }).click();

  await expect
    .poll(async () => (await readConfig()).dealPipelineStatuses)
    .toEqual([...defaultConfiguration.dealPipelineStatuses, "site-review"]);
  expect((await readConfig()).dealStages).toContainEqual({
    value: "site-review",
    label: "Site review",
  });
});

it("drops the selection of a new stage that is renamed before the save", async () => {
  const { screen, readConfig } = await renderSettings();
  const stages = screen.getByRole("group", { name: "Stages" });
  await expect.element(stages.getByRole("textbox").first()).toBeVisible();

  await stages.getByRole("button", { name: "Add" }).click();
  await stages.getByRole("textbox").last().fill("Site review");
  await screen.getByRole("button", { name: "Site review" }).click();
  await stages.getByRole("textbox").last().fill("Site visit");
  await screen.getByRole("button", { name: "Save" }).click();

  await expect
    .poll(async () => (await readConfig()).dealStages)
    .toContainEqual({ value: "site-visit", label: "Site visit" });
  expect((await readConfig()).dealPipelineStatuses).toEqual(
    defaultConfiguration.dealPipelineStatuses,
  );
});
