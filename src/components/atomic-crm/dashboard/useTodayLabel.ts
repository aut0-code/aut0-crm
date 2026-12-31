import { useLocaleState } from "ra-core";

export const useTodayLabel = () => {
  const [locale = "en"] = useLocaleState();
  return new Intl.DateTimeFormat(locale, {
    weekday: "long",
    month: "long",
    day: "numeric",
  }).format(new Date());
};
