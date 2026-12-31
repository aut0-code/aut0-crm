import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

const COLORS_ON_SHEET = cn(
  "[--side-text:var(--foreground)] [--side-label:var(--muted-foreground)] [--side-strong:var(--foreground)]",
  "[--side-accent:var(--link)] [--side-active:var(--muted)] [--side-hover:var(--accent)]",
  "[--side-control:var(--card)] [--side-control-border:var(--input)]",
);

export const SideFiltersInSheet = ({ children }: { children: ReactNode }) => (
  <div
    className={cn(
      "flex flex-col gap-4 [&_button]:min-h-11 [&_input]:h-11",
      COLORS_ON_SHEET,
    )}
  >
    {children}
  </div>
);
