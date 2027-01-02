import type { ReactNode, Ref } from "react";

export const MobileTitle = ({
  children,
  headingRef,
}: {
  children: ReactNode;
  headingRef?: Ref<HTMLHeadingElement>;
}) => (
  <h1
    ref={headingRef}
    tabIndex={headingRef ? -1 : undefined}
    className="truncate text-[21px] font-semibold tracking-[-0.01em]"
  >
    {children}
  </h1>
);
