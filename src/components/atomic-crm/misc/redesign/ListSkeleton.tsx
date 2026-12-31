import type { ComponentProps } from "react";

import { cn } from "@/lib/utils";

export const ListSkeleton = ({
  rows = 3,
  className,
  ...props
}: ComponentProps<"div"> & { rows?: number }) => (
  <div
    role="status"
    aria-busy
    className={cn("rounded-xl border bg-card p-5", className)}
    {...props}
  >
    {Array.from({ length: rows }, (_, index) => (
      <div key={index} className="flex items-center gap-3 py-3">
        <span className="size-9 rounded-full bg-track" />
        <span className="flex flex-1 flex-col gap-2">
          <span className="h-3 w-[55%] rounded-md bg-track" />
          <span className="h-2.5 w-[35%] rounded-md bg-track" />
        </span>
      </div>
    ))}
  </div>
);
