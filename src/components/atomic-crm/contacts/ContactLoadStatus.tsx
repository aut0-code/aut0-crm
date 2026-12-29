import { useEditContext, useTranslate } from "ra-core";
import { useRef } from "react";
import { Skeleton } from "@/components/ui/skeleton";

import { LoadError } from "../companies/AccountLinks";

export const ContactLoadStatus = () => {
  const translate = useTranslate();
  const containerRef = useRef<HTMLDivElement>(null);
  const { error, refetch } = useEditContext();

  return (
    <div ref={containerRef} tabIndex={-1} className="p-4 text-sm outline-none">
      {error ? (
        <LoadError
          message={translate("resources.contacts.show.error_loading")}
          onRetry={() => {
            // Retry disappears once used, which would lose the keyboard focus.
            containerRef.current?.focus();
            refetch();
          }}
        />
      ) : (
        <div
          role="status"
          aria-label={translate("crm.common.loading")}
          className="flex flex-col gap-4"
        >
          <Skeleton className="h-9" />
          <Skeleton className="h-9" />
          <Skeleton className="h-9" />
        </div>
      )}
    </div>
  );
};
