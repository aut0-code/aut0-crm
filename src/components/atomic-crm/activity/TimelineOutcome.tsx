import { useTranslate } from "ra-core";

import { cn } from "@/lib/utils";

import { CHIP_TONES, type ChipTone } from "../misc/redesign/chipTones";
import type { ActivityOutcome } from "../types";

const OUTCOME_TONES: Record<ActivityOutcome, ChipTone> = {
  spoke: "green",
  left_message: "grey",
  no_answer: "grey",
  wrong_number: "red",
  went_well: "green",
  no_decision: "grey",
  did_not_show: "orange",
};

export const TimelineOutcome = ({
  outcome,
}: {
  outcome: ActivityOutcome | null;
}) => {
  const translate = useTranslate();
  const tone = outcome && OUTCOME_TONES[outcome];
  if (!tone) return null;
  return (
    <span
      className={cn(
        "inline-flex h-6 items-center rounded-full border px-[9px] text-[12.5px] leading-[1.45] font-medium whitespace-nowrap",
        CHIP_TONES[tone],
      )}
    >
      {translate(`crm.activity.outcomes.${outcome}`)}
    </span>
  );
};
