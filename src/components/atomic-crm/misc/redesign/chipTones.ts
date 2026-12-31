export const CHIP_TONES = {
  blue: "border-chip-blue-border bg-chip-blue-bg text-chip-blue-fg",
  green: "border-chip-green-border bg-chip-green-bg text-chip-green-fg",
  grey: "border-chip-grey-border bg-chip-grey-bg text-chip-grey-fg",
  orange: "border-chip-orange-border bg-chip-orange-bg text-chip-orange-fg",
  red: "border-chip-red-border bg-chip-red-bg text-chip-red-fg",
  violet: "border-chip-violet-border bg-chip-violet-bg text-chip-violet-fg",
} as const;

export type ChipTone = keyof typeof CHIP_TONES;
