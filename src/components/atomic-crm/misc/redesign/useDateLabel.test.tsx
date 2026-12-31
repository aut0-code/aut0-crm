import { subDays } from "date-fns";
import { CoreAdminContext } from "ra-core";
import { render } from "vitest-browser-react";

import { i18nProvider } from "../../providers/commons/i18nProvider";
import { useDateLabel } from "./useDateLabel";

const YesterdayLabels = () => {
  const dateLabel = useDateLabel();
  const yesterday = subDays(new Date(), 1);
  return (
    <p>
      {dateLabel(yesterday)}, prepared {dateLabel(yesterday, { inline: true })}
    </p>
  );
};

const TodayLabel = () => {
  const dateLabel = useDateLabel();
  return <p>{dateLabel(new Date(), { kind: "relative-day" })}</p>;
};

describe("useDateLabel", () => {
  afterEach(async () => {
    await i18nProvider.changeLocale("en");
  });

  it.each([
    ["en", "Yesterday, prepared yesterday"],
    ["fr", "Hier, prepared hier"],
  ])(
    "capitalizes yesterday on its own and not in running text in %s",
    async (locale, expected) => {
      await i18nProvider.changeLocale(locale);

      const screen = await render(
        <CoreAdminContext i18nProvider={i18nProvider}>
          <YesterdayLabels />
        </CoreAdminContext>,
      );

      await expect.element(screen.getByText(expected)).toBeVisible();
    },
  );

  it.each([
    ["en", "Today"],
    ["fr", "Aujourd’hui"],
  ])("names today in %s", async (locale, expected) => {
    await i18nProvider.changeLocale(locale);

    const screen = await render(
      <CoreAdminContext i18nProvider={i18nProvider}>
        <TodayLabel />
      </CoreAdminContext>,
    );

    await expect.element(screen.getByText(expected)).toBeVisible();
  });
});
