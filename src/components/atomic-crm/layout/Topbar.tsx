import { ChevronRight } from "lucide-react";
import { useTranslate } from "ra-core";
import { Fragment, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router";
import { RefreshButton } from "@/components/admin/refresh-button";
import { ThemeModeToggle } from "@/components/admin/theme-mode-toggle";

import { GlobalSearchButton } from "../search/GlobalSearchButton";

let breadcrumbSlot: HTMLElement | null = null;
const listeners = new Set<() => void>();

const setBreadcrumbSlot = (node: HTMLElement | null) => {
  breadcrumbSlot = node;
  listeners.forEach((listener) => listener());
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const getBreadcrumbSlot = () => breadcrumbSlot;

const breadcrumbSlotRef = (node: HTMLElement | null) => {
  setBreadcrumbSlot(node);

  return () => {
    if (breadcrumbSlot === node) setBreadcrumbSlot(null);
  };
};

export const Topbar = () => (
  <header
    data-region="topbar"
    className="flex flex-wrap items-center justify-between gap-3 border-b bg-card px-8 py-3 leading-[1.45]"
  >
    <div ref={breadcrumbSlotRef} className="flex min-h-9 items-center" />
    <div className="flex items-center gap-1">
      <GlobalSearchButton />
      <ThemeModeToggle />
      <RefreshButton />
    </div>
  </header>
);

type TopbarBreadcrumbProps = {
  links: { to: string; label: string }[];
  current: string;
};

export const TopbarBreadcrumb = ({ links, current }: TopbarBreadcrumbProps) => {
  const translate = useTranslate();
  const slot = useSyncExternalStore(subscribe, getBreadcrumbSlot);
  if (!slot) return null;

  return createPortal(
    <nav aria-label={translate("crm.layout.breadcrumb")}>
      <ol className="flex items-center gap-2 text-[14px] font-medium text-muted-foreground">
        {links.map(({ to, label }) => (
          <Fragment key={to}>
            <li>
              <Link to={to} className="text-link no-underline">
                {label}
              </Link>
            </li>
            <li aria-hidden>
              <ChevronRight className="size-3.5 stroke-[1.75]" />
            </li>
          </Fragment>
        ))}
        <li aria-current="page" className="wrap-anywhere text-foreground">
          {current}
        </li>
      </ol>
    </nav>,
    slot,
  );
};
