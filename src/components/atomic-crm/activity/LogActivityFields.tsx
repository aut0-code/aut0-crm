import { useTranslate } from "ra-core";
import {
  useEffect,
  useId,
  useState,
  type AriaAttributes,
  type ReactNode,
} from "react";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";

import { MAX_ACTIVITY_MS_AHEAD } from "../providers/commons/contactActivity";
import type { ManualActivityChannel } from "../types";
import { toDateTimeLocal, type LogActivityDraft } from "./logActivityModel";

const COPY = "crm.activity.composer";
const DIRECTIONS = ["outbound", "inbound"] as const;
const TICK_MS = 5_000;

const useTickingNow = () => {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), TICK_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
};

export const DirectionField = ({
  channel,
  onChange,
  ...props
}: {
  channel: ManualActivityChannel;
  className: string;
  value: LogActivityDraft["direction"];
  isReadOnly: boolean;
  onChange: (direction: LogActivityDraft["direction"]) => void;
}) => {
  const translate = useTranslate();
  return (
    <ChoiceField
      {...props}
      label={translate(`${COPY}.direction`)}
      items={DIRECTIONS.map((value) => ({
        value,
        label: translate(`${COPY}.directions.${channel}.${value}`),
      }))}
      onChange={(direction) => direction && onChange(direction)}
    />
  );
};

export const TimeField = ({
  className,
  chosenTime,
  sentAt,
  error,
  isReadOnly,
  onChange,
}: {
  className: string;
  chosenTime: LogActivityDraft["chosenTime"];
  sentAt: string | null;
  error?: string | false | null;
  isReadOnly: boolean;
  onChange: (chosenTime: string) => void;
}) => {
  const translate = useTranslate();
  const now = useTickingNow();
  return (
    <Field
      label={translate(`${COPY}.when`)}
      className={className}
      error={error}
    >
      {(control) => (
        <Input
          {...control}
          type="datetime-local"
          value={chosenTime ?? toDateTimeLocal(sentAt ?? now)}
          max={toDateTimeLocal(new Date(now.getTime() + MAX_ACTIVITY_MS_AHEAD))}
          readOnly={isReadOnly}
          onChange={({ target }) => onChange(target.value)}
        />
      )}
    </Field>
  );
};

export const ChoiceField = <T extends string | null>({
  label,
  className,
  items,
  value,
  isReadOnly,
  onChange,
}: {
  label: string;
  className: string;
  items: { value: T; label: string }[];
  value: T;
  isReadOnly: boolean;
  onChange: (value: T | null) => void;
}) => (
  <Field label={label} className={className}>
    {({ id }) => (
      <Select
        items={items}
        value={value}
        readOnly={isReadOnly}
        onValueChange={onChange}
      >
        <SelectTrigger id={id} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    )}
  </Field>
);

export const Field = ({
  label,
  className,
  error,
  hint,
  children,
}: {
  label: string;
  className?: string;
  error?: string | false | null;
  hint?: string;
  children: (control: { id: string } & AriaAttributes) => ReactNode;
}) => {
  const id = useId();
  const errorId = useId();
  const hintId = useId();
  const describedBy = [error && errorId, hint && hintId].filter(Boolean);
  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      <Label htmlFor={id}>{label}</Label>
      {children({
        id,
        ...(error && { "aria-invalid": true }),
        ...(describedBy.length > 0 && {
          "aria-describedby": describedBy.join(" "),
        }),
      })}
      {error && (
        <p id={errorId} role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {hint && (
        <p id={hintId} className="text-[13px] text-muted-foreground">
          {hint}
        </p>
      )}
    </div>
  );
};
