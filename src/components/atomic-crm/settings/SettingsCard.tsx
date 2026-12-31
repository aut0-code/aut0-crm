import { useId, type ComponentProps, type ReactNode, type Ref } from "react";

import { cn } from "@/lib/utils";

export const SettingsCard = ({
  id,
  title,
  description,
  headingRef,
  children,
}: {
  id: string;
  title: string;
  description: string;
  headingRef: Ref<HTMLHeadingElement>;
  children: ReactNode;
}) => {
  const headingId = useId();
  return (
    <section
      id={id}
      aria-labelledby={headingId}
      className="flex flex-col gap-4 rounded-xl border bg-card p-5 text-[14.5px] leading-[1.45] text-card-foreground"
    >
      <div>
        <h2
          id={headingId}
          ref={headingRef}
          tabIndex={-1}
          className="text-[18px] font-semibold tracking-[-0.01em]"
        >
          {title}
        </h2>
        <p className="mt-1 text-[15px] text-foreground-soft">{description}</p>
      </div>
      {children}
    </section>
  );
};

export const SettingsRows = ({ children }: { children: ReactNode }) => (
  <ul className="overflow-clip rounded-xl border">{children}</ul>
);

export const SettingsRow = ({ className, ...props }: ComponentProps<"li">) => (
  <li
    className={cn(
      "min-h-16 border-b px-3.5 last:border-b-0 hover:bg-panel",
      className,
    )}
    {...props}
  />
);
