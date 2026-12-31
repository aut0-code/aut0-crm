import type { PropsWithChildren } from "react";
import { Notification } from "@/components/admin/notification";
import { useConfigurationContext } from "@/components/atomic-crm/root/ConfigurationContext";

const LOGO_CLASS = "h-8 w-20 object-contain md:h-[35px] md:w-[88px]";

export const Layout = ({ children }: PropsWithChildren) => {
  const { darkModeLogo, lightModeLogo, title } = useConfigurationContext();

  return (
    <div className="flex min-h-screen flex-wrap bg-card text-[15px] leading-[1.45] text-card-foreground">
      <main className="flex min-w-0 flex-[1_1_440px] flex-col gap-8 px-5 py-6 md:gap-0 md:p-10">
        <img
          className={`[.light_&]:hidden ${LOGO_CLASS}`}
          src={darkModeLogo}
          alt={title}
        />
        <img
          className={`[.dark_&]:hidden ${LOGO_CLASS}`}
          src={lightModeLogo}
          alt={title}
        />
        <div className="flex flex-1 justify-center md:items-center">
          <div className="flex w-full max-w-[380px] min-w-0 flex-col gap-4">
            {children}
          </div>
        </div>
      </main>
      <aside
        data-region="brand-panel"
        className="hidden min-h-[360px] min-w-0 flex-[1.15_1_460px] flex-col justify-end bg-brand-panel bg-brand-panel-gradient p-14 text-white md:flex"
      />
      <Notification />
    </div>
  );
};
