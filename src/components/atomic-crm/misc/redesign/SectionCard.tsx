import type { ComponentProps, ReactNode } from "react";

import { cn } from "@/lib/utils";

export const SectionCard = ({
  title,
  action,
  className,
  children,
  ...props
}: Omit<ComponentProps<"div">, "title"> & {
  title: ReactNode;
  action?: ReactNode;
}) => (
  <div
    className={cn(
      "rounded-xl border bg-card p-5 text-[14.5px] leading-[1.45] text-card-foreground",
      className,
    )}
    {...props}
  >
    <div className="flex min-h-8 items-center justify-between gap-3">
      <h2 className="text-[18px] font-semibold tracking-[-0.01em]">{title}</h2>
      {action && (
        <div className="flex items-center text-[14px] font-medium text-link">
          {action}
        </div>
      )}
    </div>
    {children}
  </div>
);
