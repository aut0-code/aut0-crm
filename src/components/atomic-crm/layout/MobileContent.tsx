import { type ReactNode } from "react";

export const MobileContent = ({ children }: { children: ReactNode }) => (
  <main
    className="max-w-screen-xl mx-auto pt-20 px-4 pb-24 min-h-screen overflow-y-auto wrap-anywhere"
    id="main-content"
  >
    {children}
  </main>
);
