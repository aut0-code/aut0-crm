import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { SideFilterGroupLabelContext } from "./sideFilters";

export const SideFilterGroup = ({
  icon: Icon,
  label,
  layout = "list",
  children,
}: {
  icon: LucideIcon;
  label: string;
  layout?: "list" | "grid";
  children?: ReactNode;
}) => (
  <section aria-label={label} className="flex flex-col gap-[5px]">
    <h3 className="m-0 flex items-center gap-2 px-3 text-[13px] leading-[20px] font-medium text-(--side-label)">
      <Icon aria-hidden size={15} strokeWidth={1.75} className="shrink-0" />
      {label}
    </h3>
    <div
      className={
        layout === "grid"
          ? "grid grid-cols-[2fr_3fr] gap-x-[2px] gap-y-[1px]"
          : "flex flex-col gap-[1px]"
      }
    >
      <SideFilterGroupLabelContext.Provider value={label}>
        {children}
      </SideFilterGroupLabelContext.Provider>
    </div>
  </section>
);
