import { cn } from "@/lib/utils";
import { slotRef } from "./slotStore";

/** The place in the sidebar that the current page fills with a `SideSection`. */
export const SideSectionSlot = ({ className }: { className?: string }) => (
  <div
    ref={slotRef}
    className={cn("flex min-h-0 flex-1 flex-col", className)}
  />
);
