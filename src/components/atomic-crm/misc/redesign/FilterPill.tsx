import { ChevronDown, X } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

import { cn } from "@/lib/utils";

export const FilterPill = ({
  className,
  children,
  ...props
}: ComponentProps<"button">) => (
  <button
    type="button"
    aria-haspopup="listbox"
    className={cn(
      "inline-flex h-9 items-center gap-1.5 rounded-lg border border-input bg-card px-[11px] text-[14px] leading-[normal] whitespace-nowrap text-foreground transition-colors hover:bg-panel",
      className,
    )}
    {...props}
  >
    {children}
    <ChevronDown
      aria-hidden
      size={14}
      strokeWidth={1.75}
      className="shrink-0 text-muted-foreground"
    />
  </button>
);

type AppliedFilterPillProps = Omit<ComponentProps<"span">, "children"> & {
  label: ReactNode;
  removeLabel: string;
  onRemove: () => void;
};

export const AppliedFilterPill = ({
  label,
  removeLabel,
  onRemove,
  className,
  ...props
}: AppliedFilterPillProps) => (
  <span
    className={cn(
      "inline-flex h-9 items-center rounded-lg border border-selected-border bg-selected pl-3 text-[14px] leading-[1.45] font-medium whitespace-nowrap text-chip-blue-fg",
      className,
    )}
    {...props}
  >
    {label}
    <button
      type="button"
      aria-label={removeLabel}
      onClick={onRemove}
      className="inline-flex size-[34px] shrink-0 items-center justify-center rounded-lg"
    >
      <X aria-hidden size={14} strokeWidth={1.75} />
    </button>
  </span>
);
