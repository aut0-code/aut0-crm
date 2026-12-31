import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

import { CHIP_TONES, type ChipTone } from "./chipTones";

export const TimelineItem = ({
  icon: Icon,
  tone,
  title,
  time,
  body,
  chip,
  hoverActions,
}: {
  icon: LucideIcon;
  tone: ChipTone;
  title: ReactNode;
  time: string;
  body?: ReactNode;
  chip?: ReactNode;
  hoverActions?: ReactNode;
}) => (
  <li className="group/timeline flex gap-3.5 leading-[1.45]">
    <span className="flex shrink-0 flex-col items-center">
      <span
        className={cn(
          "inline-flex size-[34px] items-center justify-center rounded-full border",
          CHIP_TONES[tone],
        )}
      >
        <Icon aria-hidden size={16} strokeWidth={1.75} className="shrink-0" />
      </span>
      <span className="w-px flex-1 bg-border group-last/timeline:hidden" />
    </span>
    <div className="flex min-w-0 flex-1 flex-col gap-1.5 pt-[5px] pb-6 group-last/timeline:pb-0">
      <div
        className={cn(
          "group/title relative flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5",
          hoverActions && "pointer-coarse:pr-9",
        )}
      >
        <span className="text-[14.5px] [&_b]:font-medium">{title}</span>
        <span
          className={cn(
            "text-[13px] whitespace-nowrap text-muted-foreground",
            hoverActions &&
              "pointer-fine:group-focus-within/title:opacity-0 pointer-fine:group-hover/timeline:opacity-0 pointer-fine:group-has-aria-expanded/title:opacity-0",
          )}
        >
          {time}
        </span>
        {hoverActions && (
          <span className="absolute top-1/2 right-0 -translate-y-1/2 opacity-0 group-focus-within/title:opacity-100 group-hover/timeline:opacity-100 group-has-aria-expanded/title:opacity-100 pointer-coarse:opacity-100">
            {hoverActions}
          </span>
        )}
      </div>
      {body && (
        <div className="max-w-[68ch] text-[15px] text-foreground-soft">
          {body}
        </div>
      )}
      {chip && <div className="text-[14.5px] max-md:text-[15px]">{chip}</div>}
    </div>
  </li>
);
