import type { LucideIcon } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

import { cn } from "@/lib/utils";

type EmptyStateProps = Omit<ComponentProps<"div">, "title" | "children"> & {
  icon: LucideIcon;
  title: ReactNode;
  description: ReactNode;
  actions?: ReactNode;
};

export const EmptyState = ({
  icon: Icon,
  title,
  description,
  actions,
  className,
  ...props
}: EmptyStateProps) => (
  <div
    className={cn(
      "flex flex-col items-start gap-2.5 rounded-xl border bg-card p-6 text-[15px] leading-[1.45] text-foreground",
      className,
    )}
    {...props}
  >
    <Icon aria-hidden size={26} strokeWidth={1.75} className="text-link" />
    <h3 className="text-lg leading-[1.45] font-semibold">{title}</h3>
    <p className="text-foreground-soft">{description}</p>
    {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
  </div>
);
