import type { ReactNode } from "react";

export const DealSection = ({
  region,
  title,
  action,
  children,
}: {
  region: string;
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) => (
  <div data-region={region}>
    <div className="flex min-h-8 items-center justify-between gap-3">
      <h2 className="text-[18px] font-semibold tracking-[-0.01em]">{title}</h2>
      {action}
    </div>
    {children}
  </div>
);
