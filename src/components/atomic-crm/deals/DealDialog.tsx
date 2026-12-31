import { Form, useTranslate } from "ra-core";
import type { ComponentProps, ReactNode } from "react";

import { SaveButton } from "@/components/admin/form";
import { Button } from "@/components/ui/button";
import {
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

export const DealDialogContent = ({
  className,
  ...props
}: ComponentProps<typeof DialogContent>) => (
  <DialogContent
    showCloseButton={false}
    className={cn("max-w-[min(100%-2rem,432px)] sm:max-w-[432px]", className)}
    {...props}
  />
);

export const DealDialogActions = ({
  start,
  children,
}: {
  start?: ReactNode;
  children: ReactNode;
}) => {
  const translate = useTranslate();
  return (
    <DialogFooter className="flex-row flex-wrap justify-end">
      {start && <div className="mr-auto">{start}</div>}
      <DialogClose render={<Button variant="outline" size="lg" />}>
        {translate("ra.action.cancel")}
      </DialogClose>
      {children}
    </DialogFooter>
  );
};

export const DealFormContent = ({
  className,
  ...props
}: ComponentProps<typeof DealDialogContent>) => (
  <DealDialogContent
    className={cn("top-1/20 flex max-h-9/10 translate-y-0 flex-col", className)}
    {...props}
  />
);

export const DealForm = ({
  title,
  start,
  children,
  ...props
}: ComponentProps<typeof Form> & { title: string; start?: ReactNode }) => (
  <>
    <DialogTitle>{title}</DialogTitle>
    <Form className="flex min-h-0 flex-col gap-4" {...props}>
      {/* The negative margin leaves room for the focus rings that scrolling would clip. */}
      <div className="-m-1 flex min-h-0 flex-col gap-4 overflow-y-auto p-1 *:grid-cols-1">
        {children}
      </div>
      <DealDialogActions start={start}>
        <SaveButton size="lg" icon={null} />
      </DealDialogActions>
    </Form>
  </>
);
