import type { ComponentProps, ReactNode } from "react";

import { cn } from "@/lib/utils";

type SegmentedControlProps<T extends string> = Omit<
  ComponentProps<"div">,
  "children" | "onChange"
> & {
  options: { value: T; label: ReactNode }[];
  value: T;
  onChange: (value: T) => void;
  size?: "default" | "phone";
};

const BUTTON_SIZES = {
  default: "h-8 px-[13px] whitespace-nowrap",
  phone: "h-11 px-[22px] max-[359px]:px-3",
};

export const SegmentedControl = <T extends string>({
  options,
  value,
  onChange,
  size = "default",
  className,
  ...props
}: SegmentedControlProps<T>) => (
  <div
    role="group"
    className={cn(
      "inline-flex max-w-full gap-0.5 rounded-[9px] border bg-muted p-[3px]",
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
        className={cn(
          "rounded-[6px] text-[14px] leading-[normal] font-medium text-foreground-soft transition-colors hover:text-foreground aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-raised",
          BUTTON_SIZES[size],
        )}
      >
        {option.label}
      </button>
    ))}
  </div>
);
