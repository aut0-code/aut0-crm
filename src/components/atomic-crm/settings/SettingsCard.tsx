import { useId, type ComponentProps, type ReactNode, type Ref } from "react";

import { cn } from "@/lib/utils";

export const SettingsCard = ({
  id,
  title,
  description,
  headingRef,
  action,
  children,
}: {
  id?: string;
  title: string;
  description?: string;
  headingRef?: Ref<HTMLHeadingElement>;
  action?: ReactNode;
  children: ReactNode;
}) => {
  const headingId = useId();
  return (
    <section
      id={id}
      aria-labelledby={headingId}
      className="flex flex-col gap-4 rounded-xl border bg-card p-5 text-[14.5px] leading-[1.45] text-card-foreground"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2
            id={headingId}
            ref={headingRef}
            tabIndex={headingRef ? -1 : undefined}
            className="text-[18px] font-semibold tracking-[-0.01em]"
          >
            {title}
          </h2>
          {description && (
            <p className="mt-1 text-[15px] text-foreground-soft">
              {description}
            </p>
          )}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
};

const ROWS_CLASS = "overflow-clip rounded-xl border";
const ROW_CLASS = "min-h-16 border-b px-3.5 last:border-b-0 hover:bg-panel";

export const SettingsRows = ({ children }: { children: ReactNode }) => (
  <ul className={ROWS_CLASS}>{children}</ul>
);

export const SettingsRow = ({ className, ...props }: ComponentProps<"li">) => (
  <li className={cn(ROW_CLASS, className)} {...props} />
);

export const SettingsFieldRows = ({ children }: { children: ReactNode }) => (
  <div className={ROWS_CLASS}>{children}</div>
);

export const SettingsFieldRow = ({
  className,
  ...props
}: ComponentProps<"div">) => (
  <div className={cn(ROW_CLASS, className)} {...props} />
);
