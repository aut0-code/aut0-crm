import { CircleAlert, CircleCheck, Info, X } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const TYPES = {
  success: { icon: CircleCheck, color: "text-chip-green-fg" },
  info: { icon: Info, color: "text-link" },
  warning: { icon: CircleAlert, color: "text-chip-orange-fg" },
  error: { icon: CircleAlert, color: "text-chip-red-fg" },
};

type ToastProps = Omit<ComponentProps<"div">, "children"> & {
  type: keyof typeof TYPES;
  message: ReactNode;
  action?: { label: ReactNode; onClick: () => void };
  onClose?: () => void;
  closeLabel?: string;
};

export const Toast = ({
  type,
  message,
  action,
  onClose,
  closeLabel,
  className,
  ...props
}: ToastProps) => {
  const { icon: Icon, color } = TYPES[type];
  return (
    <div
      role="status"
      className={cn(
        "flex items-center gap-2.5 rounded-[10px] border bg-card px-4 py-3.5 font-sans text-[15px] leading-[1.45] text-foreground shadow-lifted",
        className,
      )}
      {...props}
    >
      <Icon
        aria-hidden
        size={19}
        strokeWidth={1.75}
        className={cn("shrink-0", color)}
      />
      <span className="min-w-0 flex-1 wrap-anywhere">{message}</span>
      {action && (
        <Button
          variant="ghost"
          size="sm"
          className="px-3.5"
          onClick={action.onClick}
        >
          {action.label}
        </Button>
      )}
      {onClose && (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={closeLabel}
          onClick={onClose}
        >
          <X />
        </Button>
      )}
    </div>
  );
};
