import { RefreshCw } from "lucide-react";
import { useTimeout, useTranslate } from "ra-core";

import { Button } from "@/components/ui/button";

import { AlertBanner } from "./AlertBanner";
import { ListSkeleton } from "./ListSkeleton";

export const CardSkeleton = ({ label }: { label: string }) => {
  const oneSecondHasPassed = useTimeout(1000);
  if (!oneSecondHasPassed) return null;
  return <ListSkeleton aria-label={label} className="w-full border-0 p-0" />;
};

export const CardLoadFailure = ({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}) => {
  const translate = useTranslate();
  return (
    <AlertBanner
      tone="error"
      className="mt-2.5"
      action={
        <Button type="button" variant="secondary" onClick={onRetry}>
          <RefreshCw aria-hidden />
          {translate("crm.common.retry")}
        </Button>
      }
    >
      {message}
    </AlertBanner>
  );
};
