import { GlobalSearchButton } from "../search/GlobalSearchButton";

type MobileHeaderProps = {
  children: React.ReactNode;
  hasSearch?: boolean;
};

// The search lives here rather than in each screen: there is no Cmd+K on a
// phone, so this header is the only place reachable from every mobile page.
const MobileHeader = ({ children, hasSearch = true }: MobileHeaderProps) => {
  return (
    // Without overflow-clip, Chromium antialiases the search icon unlike the design.
    <header
      data-region="app-bar"
      className="fixed inset-x-0 top-0 z-10 flex h-16 items-center justify-between gap-2 overflow-clip bg-sidebar-gradient pr-[max(1rem,env(safe-area-inset-right))] pl-[max(1rem,env(safe-area-inset-left))] leading-[1.45] text-white [&_button]:size-11 [&_button]:text-white [&_button:hover]:bg-white/10 [&_button:hover]:text-white [&>*]:min-w-0"
    >
      {children}
      {hasSearch && <GlobalSearchButton variant="icon" />}
    </header>
  );
};

export default MobileHeader;
