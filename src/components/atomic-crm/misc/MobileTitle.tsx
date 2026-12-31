import type { ReactNode } from "react";

export const MobileTitle = ({ children }: { children: ReactNode }) => (
  <h1 className="truncate text-[21px] font-semibold tracking-[-0.01em]">
    {children}
  </h1>
);
