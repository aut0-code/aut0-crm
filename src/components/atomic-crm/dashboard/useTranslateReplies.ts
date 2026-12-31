import { useTranslate } from "ra-core";

export const useTranslateReplies = () => {
  const translate = useTranslate();
  return (key: string, options?: Record<string, unknown>) =>
    translate(`crm.today.replies.${key}`, options);
};
