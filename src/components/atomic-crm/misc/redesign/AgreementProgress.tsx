import type { ComponentProps, ReactNode } from "react";

import { cn } from "@/lib/utils";

const barColor = (isReached: boolean) => (isReached ? "bg-brand" : "bg-track");

type AgreementProgressProps = Omit<ComponentProps<"div">, "children"> & {
  steps: { key: string; label: ReactNode; detail?: ReactNode }[];
  current: number;
};

export const AgreementProgress = ({
  steps,
  current,
  className,
  ...props
}: AgreementProgressProps) => (
  <div className={cn("rounded-xl border bg-card p-5", className)} {...props}>
    <ol className="flex flex-wrap gap-2">
      {steps.map(({ key, label, detail }, index) => (
        <li
          key={key}
          aria-current={index === current ? "step" : undefined}
          className="flex flex-[1_1_90px] flex-col gap-2"
        >
          <span
            className={cn("h-1.5 rounded-[3px]", barColor(index <= current))}
          />
          <div className="flex flex-col gap-0.5">
            <span
              className={cn(
                "text-[14px] leading-[1.45] font-medium",
                index <= current ? "text-foreground" : "text-muted-foreground",
                index === current && "font-semibold",
              )}
            >
              {label}
            </span>
            <span className="text-[13px] leading-[1.45] text-muted-foreground">
              {detail}
            </span>
          </div>
        </li>
      ))}
    </ol>
  </div>
);

type AgreementProgressMiniProps = Omit<ComponentProps<"div">, "children"> & {
  stepCount: number;
  current: number;
  label: string;
};

export const AgreementProgressMini = ({
  stepCount,
  current,
  label,
  className,
  ...props
}: AgreementProgressMiniProps) => (
  <div
    role="img"
    aria-label={label}
    className={cn("rounded-xl border bg-card p-4", className)}
    {...props}
  >
    <div aria-hidden className="flex gap-1">
      {Array.from({ length: stepCount }, (_, index) => (
        <span
          key={index}
          className={cn("h-1 flex-1 rounded-[3px]", barColor(index <= current))}
        />
      ))}
    </div>
  </div>
);
