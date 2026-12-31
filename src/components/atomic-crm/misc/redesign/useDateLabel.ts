import { useLocaleState, useTranslate } from "ra-core";

import { formatDateLabel, type DateLabelKind } from "./formatDateLabel";

/** `inline` is for running text, where `yesterday` is lower case. */
export const useDateLabel = () => {
  const [locale = "en"] = useLocaleState();
  const translate = useTranslate();

  return (
    value: string | Date,
    {
      kind = "event",
      inline = false,
    }: { kind?: DateLabelKind; inline?: boolean } = {},
  ) =>
    formatDateLabel(value, {
      now: new Date(),
      kind,
      locale,
      today: translate("crm.layout.date.today"),
      yesterday: translate(
        inline
          ? "crm.layout.date.yesterday_inline"
          : "crm.layout.date.yesterday",
      ),
    });
};
