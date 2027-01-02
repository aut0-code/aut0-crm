import type { LucideIcon } from "lucide-react";
import { useId, type ReactNode } from "react";

import { Button } from "@/components/ui/button";

import { StatusChip } from "../misc/redesign/StatusChip";
import { STATUS_MEANINGS, useTranslateGoogle } from "./GoogleConnections";

const CARD_STATUS_MEANINGS = {
  ...STATUS_MEANINGS,
  partly_connected: "pending",
} as const;

export type GoogleCardAction = {
  name: "connect" | "reconnect" | "disconnect";
  onPress: () => void;
};

export const GoogleConnectionCard = ({
  Icon,
  title,
  status,
  description,
  detail,
  actions,
  isChanging,
  children,
}: {
  Icon: LucideIcon;
  title: string;
  status: keyof typeof CARD_STATUS_MEANINGS;
  description: string;
  detail: ReactNode;
  actions: GoogleCardAction[];
  isChanging: boolean;
  children: ReactNode;
}) => {
  const translate = useTranslateGoogle();
  const headingId = useId();

  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-wrap items-start gap-4 rounded-xl border bg-card p-5 text-[14.5px] leading-[1.45] text-card-foreground"
    >
      <span
        aria-hidden
        className="flex size-11 shrink-0 items-center justify-center rounded-lg border border-chip-blue-border bg-chip-blue-bg text-chip-blue-fg"
      >
        <Icon className="size-[21px] stroke-[1.75]" />
      </span>
      <div className="flex min-w-0 flex-[1_1_200px] flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <h2
            id={headingId}
            className="min-w-0 text-[18px] font-semibold wrap-anywhere"
          >
            {title}
          </h2>
          <StatusChip
            meaning={CARD_STATUS_MEANINGS[status]}
            label={translate(`status.${status}`)}
          />
        </div>
        <p className="text-foreground-soft">{description}</p>
        {detail && (
          <div className="text-[13px] wrap-anywhere text-muted-foreground">
            {detail}
          </div>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        {actions.map(({ name, onPress }) => (
          <Button
            key={name}
            type="button"
            variant={name === "disconnect" ? "secondary" : "default"}
            aria-label={translate(`${name}_account`, { account: title })}
            disabled={isChanging}
            focusableWhenDisabled
            onClick={onPress}
          >
            {translate(name)}
          </Button>
        ))}
      </div>
      {children}
    </section>
  );
};
