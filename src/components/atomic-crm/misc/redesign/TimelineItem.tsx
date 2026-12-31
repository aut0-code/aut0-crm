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
}: {
  icon: LucideIcon;
  tone: ChipTone;
  title: ReactNode;
  time: string;
  body?: ReactNode;
  chip?: ReactNode;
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
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
        <span className="text-[14.5px] [&_b]:font-medium">{title}</span>
        <span className="text-[13px] whitespace-nowrap text-muted-foreground">
          {time}
        </span>
      </div>
      {body && (
        <p className="max-w-[68ch] text-[15px] text-foreground-soft">{body}</p>
      )}
      {chip && <div className="flex">{chip}</div>}
    </div>
  </li>
);
