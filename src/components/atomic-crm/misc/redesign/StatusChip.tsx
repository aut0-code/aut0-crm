import {
  Ban,
  CalendarDays,
  Check,
  CircleDashed,
  Clock,
  Mail,
  Pause,
  Pencil,
  Phone,
  type LucideIcon,
  Reply,
  Send,
  User,
  Users,
  X,
} from "lucide-react";

import { cn } from "@/lib/utils";

import { CHIP_TONES, type ChipTone } from "./chipTones";

const CHIP_MEANINGS = {
  direct: { tone: "blue", marker: User },
  shared: { tone: "violet", marker: Users },
  blocked: { tone: "red", marker: Ban },
  none: { tone: "grey", marker: CircleDashed },
  pending: { tone: "violet", marker: Clock },
  "waiting-signature": { tone: "orange", marker: Clock },
  approved: { tone: "green", marker: Check },
  rejected: { tone: "grey", marker: X },
  draft: { tone: "grey", marker: Pencil },
  running: { tone: "blue", marker: Send },
  paused: { tone: "orange", marker: Pause },
  interested: { tone: "blue", marker: Reply },
  "meeting-accepted": { tone: "green", marker: CalendarDays },
  hot: { tone: "orange", marker: "dot" },
  warm: { tone: "blue", marker: "dot" },
  cold: { tone: "grey", marker: "dot" },
  "in-contract": { tone: "green", marker: "dot" },
  email: { tone: "grey", marker: Mail },
  text: { tone: "grey", marker: Phone },
  tag: { tone: "grey", marker: null },
} satisfies Record<
  string,
  { tone: ChipTone; marker: LucideIcon | "dot" | null }
>;

export type ChipMeaning = keyof typeof CHIP_MEANINGS;

export const StatusChip = ({
  meaning,
  label,
  isTruncated = false,
  className,
}: {
  meaning: ChipMeaning;
  label: string | null;
  /** Cuts a label wider than the parent, and gives its full text on hover. */
  isTruncated?: boolean;
  className?: string;
}) => {
  if (!label?.trim()) return null;
  const { tone, marker: Marker } = CHIP_MEANINGS[meaning];
  return (
    <span
      className={cn(
        "inline-flex h-6 items-center gap-[5px] rounded-full border px-[9px] text-[12.5px] leading-[1.45] font-medium whitespace-nowrap",
        CHIP_TONES[tone],
        isTruncated && "max-w-full",
        className,
      )}
    >
      {Marker === "dot" ? (
        <span
          aria-hidden
          className="size-1.5 shrink-0 rounded-full bg-current"
        />
      ) : (
        Marker && (
          <Marker aria-hidden size={13} strokeWidth={2} className="shrink-0" />
        )
      )}
      {isTruncated ? (
        <span className="truncate" title={label}>
          {label}
        </span>
      ) : (
        label
      )}
    </span>
  );
};
