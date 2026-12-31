import type { ComponentProps, ReactNode } from "react";

import { CancelButton } from "@/components/admin/cancel-button";
import { SaveButton } from "@/components/admin/form";
import { cn } from "@/lib/utils";

export const FormToolbar = () => (
  <div
    role="toolbar"
    className="sticky flex pt-4 pb-4 md:pb-0 bottom-0 bg-linear-to-b from-transparent to-card to-10% flex-row justify-end gap-2"
  >
    <CancelButton />
    <SaveButton />
  </div>
);

export const FormSaveBar = ({
  start,
  className,
  children,
  ...props
}: ComponentProps<"div"> & { start?: ReactNode }) => (
  <div
    className={cn(
      "flex flex-wrap items-center justify-between gap-2.5 border-t bg-panel px-6 py-4",
      className,
    )}
    {...props}
  >
    {start}
    <div className="ml-auto flex flex-wrap items-center gap-2">{children}</div>
  </div>
);
