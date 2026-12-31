import { Building2, type LucideIcon, Stethoscope } from "lucide-react";
import { useTranslate } from "ra-core";

import { cn } from "@/lib/utils";

import { CHIP_TONES, type ChipTone } from "../misc/redesign/chipTones";
import type { CompanyType } from "../types";

const TYPE_PILLS: Record<CompanyType, { tone: ChipTone; icon: LucideIcon }> = {
  provider: { tone: "green", icon: Stethoscope },
  rcm: { tone: "blue", icon: Building2 },
};

export const CompanyTypePill = ({ type }: { type: CompanyType }) => {
  const translate = useTranslate();
  const { tone, icon: Icon } = TYPE_PILLS[type];
  return (
    <span
      className={cn(
        "inline-flex h-6 items-center gap-[5px] rounded-full border px-[9px] text-[12.5px] font-medium whitespace-nowrap",
        CHIP_TONES[tone],
      )}
    >
      <Icon aria-hidden size={13} strokeWidth={2} className="shrink-0" />
      {translate(`resources.companies.company_types.${type}`)}
    </span>
  );
};
