import type { ComponentProps, ReactNode } from "react";

import { cn } from "@/lib/utils";

type UnderlineTabsProps<T extends string> = Omit<
  ComponentProps<"div">,
  "children" | "onChange"
> & {
  tabs: { value: T; label: ReactNode }[];
  value: T;
  onChange: (value: T) => void;
};

export const UnderlineTabs = <T extends string>({
  tabs,
  value,
  onChange,
  className,
  ...props
}: UnderlineTabsProps<T>) => (
  <div className={cn("flex gap-6 border-b", className)} {...props}>
    {tabs.map((tab) => (
      <button
        key={tab.value}
        type="button"
        aria-current={tab.value === value ? "true" : undefined}
        onClick={() => onChange(tab.value)}
        className="-mb-px h-11 border-b-2 border-transparent text-[15px] leading-[normal] font-medium text-foreground-soft transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring aria-[current=true]:border-brand aria-[current=true]:font-semibold aria-[current=true]:text-foreground"
      >
        {tab.label}
      </button>
    ))}
  </div>
);
