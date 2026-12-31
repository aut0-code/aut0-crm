import type { ComponentProps, ReactNode } from "react";

import { cn } from "@/lib/utils";

type SegmentedControlProps<T extends string> = Omit<
  ComponentProps<"div">,
  "children" | "onChange"
> & {
  options: { value: T; label: ReactNode }[];
  value: T;
  onChange: (value: T) => void;
};

export const SegmentedControl = <T extends string>({
  options,
  value,
  onChange,
  className,
  ...props
}: SegmentedControlProps<T>) => (
  <div
    role="group"
    className={cn(
      "inline-flex gap-0.5 rounded-[9px] border bg-muted p-[3px]",
      className,
    )}
    {...props}
  >
    {options.map((option) => (
      <button
        key={option.value}
        type="button"
        aria-pressed={option.value === value}
        onClick={() => onChange(option.value)}
        className="h-8 rounded-[6px] px-[13px] text-[14px] leading-[normal] font-medium whitespace-nowrap text-foreground-soft transition-colors hover:text-foreground aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-raised"
      >
        {option.label}
      </button>
    ))}
  </div>
);
