import type { ComponentProps, ReactNode } from "react";

import { cn } from "@/lib/utils";

export const PageTitle = ({
  title,
  subtitle,
  actions,
  className,
  ...props
}: Omit<ComponentProps<"div">, "title" | "children"> & {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
}) => (
  <div
    className={cn(
      "flex flex-wrap items-end justify-between gap-4 leading-[1.45]",
      className,
    )}
    {...props}
  >
    <div className="flex flex-col gap-1">
      <h1 className="text-[30px] leading-[1.15] font-semibold tracking-[-0.02em]">
        {title}
      </h1>
      {subtitle && (
        <p className="text-[15px] text-foreground-soft">{subtitle}</p>
      )}
    </div>
    {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
  </div>
);
