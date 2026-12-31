import { Trash2 } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";

export const FormCard = ({
  footer,
  className,
  children,
  ...props
}: ComponentProps<"div"> & { footer?: ReactNode }) => (
  <div
    className={cn(
      "w-full max-w-[1000px] overflow-hidden rounded-xl border bg-card",
      className,
    )}
    {...props}
  >
    <div className="px-7">{children}</div>
    {footer}
  </div>
);

export const FormSection = ({
  title,
  note,
  className,
  children,
  ...props
}: Omit<ComponentProps<"section">, "title"> & {
  title: ReactNode;
  note?: ReactNode;
}) => (
  <section
    className={cn(
      "flex flex-wrap gap-x-10 gap-y-4 border-b py-7 leading-[1.45] last:border-b-0",
      className,
    )}
    {...props}
  >
    <div className="max-w-[260px] flex-[1_1_200px]">
      <h2 className="text-[17px] leading-[1.45] font-semibold">{title}</h2>
      {note && (
        <p className="mt-1 text-sm leading-[1.45] text-muted-foreground">
          {note}
        </p>
      )}
    </div>
    <div className="flex min-w-0 flex-[3_1_420px] flex-col gap-4">
      {children}
    </div>
  </section>
);

export const FormRow = ({ className, ...props }: ComponentProps<"div">) => (
  <div className={cn("flex flex-wrap items-end gap-4", className)} {...props} />
);

export const FormChannelRow = ({
  valueId,
  valueLabel,
  valueControl,
  typeId,
  typeLabel,
  typeValue,
  typeOptions,
  onTypeChange,
  removeLabel,
  onRemove,
  error,
  className,
}: {
  valueId: string;
  valueLabel: ReactNode;
  valueControl: ReactNode;
  typeId: string;
  typeLabel: ReactNode;
  typeValue: string;
  typeOptions: readonly { value: string; label: string }[];
  onTypeChange?: (value: string) => void;
  removeLabel?: string;
  onRemove?: () => void;
  error?: ReactNode;
  className?: string;
}) => (
  <div className={cn("flex flex-col gap-1.5", className)}>
    <FormRow>
      <div className="flex min-w-0 flex-[3_1_220px] flex-col gap-1.5 max-md:basis-full">
        <Label htmlFor={valueId}>{valueLabel}</Label>
        {valueControl}
      </div>
      <div className="flex min-w-0 flex-[1_1_120px] flex-col gap-1.5">
        <Label htmlFor={typeId}>{typeLabel}</Label>
        <Select
          items={typeOptions}
          value={typeValue}
          onValueChange={(value) => {
            if (value !== null) onTypeChange?.(value);
          }}
        >
          <SelectTrigger id={typeId} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {typeOptions.map(({ value, label }) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {onRemove && (
        <Button
          type="button"
          variant="ghost"
          size="icon-lg"
          aria-label={removeLabel}
          onClick={onRemove}
        >
          <Trash2 />
        </Button>
      )}
    </FormRow>
    {error && (
      <p
        id={`${valueId}-error`}
        className="text-sm leading-[1.45] text-destructive"
      >
        {error}
      </p>
    )}
  </div>
);
