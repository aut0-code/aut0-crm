import type { ComponentProps, ReactNode } from "react";

import { cn } from "@/lib/utils";

export const DetailList = ({ className, ...props }: ComponentProps<"dl">) => (
  <dl
    className={cn("mt-2 flex flex-col leading-[1.45]", className)}
    {...props}
  />
);

export const DetailItem = ({
  label,
  children,
}: {
  label: ReactNode;
  children: ReactNode;
}) => (
  <div className="flex justify-between gap-4 border-b py-[9px] last:border-b-0">
    <dt className="shrink-0 text-[14px] text-muted-foreground">{label}</dt>
    <dd className="text-right text-[14.5px] wrap-anywhere [&_a]:text-[14px] [&_a]:font-medium [&_a]:text-link">
      {children}
    </dd>
  </div>
);
