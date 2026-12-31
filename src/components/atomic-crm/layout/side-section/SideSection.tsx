import { useContext, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ListContext, useTranslate } from "ra-core";
import {
  countAppliedFilters,
  removeFilterKeys,
  SideFilterRegistryContext,
  useSideFilterRegistry,
} from "./sideFilters";
import { useSideSectionSlot } from "./slotStore";
import "./sideSection.css";

/** Shows a page's tools in the sidebar while that page is mounted. */
export const SideSection = ({
  title,
  label = title,
  actions,
  children,
}: {
  title: string;
  /** Accessible name of the region, when it differs from the title. */
  label?: string;
  /** Shown beside the title. */
  actions?: ReactNode;
  children: ReactNode;
}) => {
  const slot = useSideSectionSlot();
  const listContext = useContext(ListContext);
  const translate = useTranslate();
  const regionRef = useRef<HTMLDivElement>(null);
  const { register, keys } = useSideFilterRegistry();
  const appliedCount = countAppliedFilters(
    listContext?.filterValues ?? {},
    keys,
  );

  if (!slot) return null;

  const handleClear = () => {
    listContext?.setFilters(removeFilterKeys(listContext.filterValues, keys));
    regionRef.current?.focus({ preventScroll: true });
  };

  return createPortal(
    <div
      ref={regionRef}
      data-region="side-section"
      role="region"
      aria-label={label}
      tabIndex={0}
      className="flex min-h-0 flex-1 flex-col gap-[11px] scroll-p-1 overflow-y-auto border-t border-(--side-divider) pt-[14px] pb-[12px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      <div className="flex min-h-[30px] items-center justify-between pr-1 pl-3">
        <h2 className="m-0 text-[14.5px] leading-[1.45] font-semibold text-(--side-strong)">
          {title}
        </h2>
        {appliedCount > 0 && (
          <button
            type="button"
            aria-label={translate("crm.sideSection.clear_label", {
              smart_count: appliedCount,
            })}
            onClick={handleClear}
            className="h-7 cursor-pointer rounded-[6px] border-0 bg-transparent px-2 text-[13px] leading-[normal] font-medium text-(--side-accent) hover:bg-(--side-hover) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            {translate("crm.sideSection.clear", { smart_count: appliedCount })}
          </button>
        )}
        {actions}
      </div>
      <SideFilterRegistryContext.Provider value={register}>
        {children}
      </SideFilterRegistryContext.Provider>
    </div>,
    slot,
  );
};
