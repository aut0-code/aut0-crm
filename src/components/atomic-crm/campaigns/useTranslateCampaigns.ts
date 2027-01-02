import { useTranslate } from "ra-core";

export const useTranslateCampaigns = () => {
  const translate = useTranslate();
  return (key: string, options?: Record<string, unknown>) =>
    translate(`crm.campaigns.${key}`, options);
};
