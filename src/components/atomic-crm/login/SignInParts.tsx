import type { ReactNode } from "react";
import { CircleAlert } from "lucide-react";

export const SignInAlert = ({ children }: { children: ReactNode }) => (
  <div
    role="alert"
    className="flex gap-2.5 rounded-lg border border-chip-red-border bg-chip-red-bg px-3.5 py-3 text-[14.5px] leading-[1.45] text-chip-red-fg"
  >
    <CircleAlert
      aria-hidden="true"
      size={18}
      strokeWidth={1.75}
      className="shrink-0"
    />
    <span className="min-w-0 flex-1 wrap-anywhere">{children}</span>
  </div>
);

export const SignInDivider = ({ children }: { children: ReactNode }) => (
  <div className="flex items-center gap-3 text-sm leading-[1.45] text-muted-foreground">
    <span className="h-px flex-1 bg-border" />
    {children}
    <span className="h-px flex-1 bg-border" />
  </div>
);
