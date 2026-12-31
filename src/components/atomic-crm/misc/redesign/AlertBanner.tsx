import { CircleAlert } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

import { cn } from "@/lib/utils";

const TONES = {
  error: {
    box: "border-chip-red-border bg-chip-red-bg",
    icon: "text-chip-red-fg",
  },
  warning: {
    box: "border-chip-orange-border bg-chip-orange-bg",
    icon: "text-chip-orange-fg",
  },
};

type AlertBannerProps = ComponentProps<"div"> & {
  tone: keyof typeof TONES;
  action?: ReactNode;
};

export const AlertBanner = ({
  tone,
  action,
  children,
  className,
  ...props
}: AlertBannerProps) => (
  <div
    role="alert"
    className={cn(
      "flex gap-3 rounded-[10px] border p-4 text-[15px] leading-[1.45] text-foreground",
      TONES[tone].box,
      className,
    )}
    {...props}
  >
    <CircleAlert
      aria-hidden
      size={19}
      strokeWidth={1.75}
      className={cn("mt-px shrink-0", TONES[tone].icon)}
    />
    <div className="flex min-w-0 flex-col items-start gap-[11px]">
      <span>{children}</span>
      {action}
    </div>
  </div>
);
