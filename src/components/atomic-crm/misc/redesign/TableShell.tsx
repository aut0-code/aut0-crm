import type { ComponentProps, ReactNode } from "react";

import { cn } from "@/lib/utils";

export type TableShellColumn = {
  id: string;
  header: ReactNode;
  width?: string;
  align?: "left" | "right";
  className?: string;
};

const BODY_CELL_CLASSES = cn(
  "[&_tbody_:is(td,th)]:h-16 [&_tbody_:is(td,th)]:px-3.5 [&_tbody_:is(td,th)]:py-2",
  "[&_tbody_:is(td,th)]:border-b [&_tbody_:is(td,th)]:align-middle",
  "[&_tbody_:is(td,th)]:text-[14.5px] [&_tbody_:is(td,th)]:font-normal",
  "[&_tbody_th]:text-left",
  "[&_tbody_tr:hover_:is(td,th)]:bg-panel",
  "[&_tbody_tr:last-child_:is(td,th)]:border-b-0",
);

export const TableShell = ({
  label,
  columns,
  className,
  children,
  ...props
}: Omit<ComponentProps<"table">, "aria-label"> & {
  label: string;
  columns: TableShellColumn[];
}) => (
  <table
    aria-label={label}
    className={cn(
      "w-full table-fixed border-separate border-spacing-0 overflow-clip rounded-xl border bg-card leading-[1.45] text-card-foreground",
      BODY_CELL_CLASSES,
      className,
    )}
    {...props}
  >
    <thead>
      <tr>
        {columns.map(({ id, header, width, align = "left", className }) => (
          <th
            key={id}
            scope="col"
            style={{ width }}
            className={cn(
              "h-[42px] border-b bg-muted px-3.5 text-[13px] font-medium text-muted-foreground",
              align === "right" ? "text-right" : "text-left",
              className,
            )}
          >
            {header}
          </th>
        ))}
      </tr>
    </thead>
    <tbody>{children}</tbody>
  </table>
);
