import { RefreshButton } from "@/components/admin/refresh-button";
import { ThemeModeToggle } from "@/components/admin/theme-mode-toggle";

import { GlobalSearchButton } from "../search/GlobalSearchButton";

export const Topbar = () => (
  <header
    data-region="topbar"
    className="flex flex-wrap items-center justify-between gap-3 border-b bg-card px-8 py-3 leading-[1.45]"
  >
    <div className="min-h-9" />
    <div className="flex items-center gap-1">
      <GlobalSearchButton />
      <ThemeModeToggle />
      <RefreshButton />
    </div>
  </header>
);
