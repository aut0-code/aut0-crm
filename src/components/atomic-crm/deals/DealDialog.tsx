import { RefreshCw } from "lucide-react";
import { Form, type FormProps, useTranslate } from "ra-core";
import type { ComponentProps, ReactNode } from "react";
import type { FieldValues } from "react-hook-form";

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

export const DealActionError = ({ message }: { message?: string }) => {
  const translate = useTranslate();
  return message ? (
    <p role="alert" className="text-sm text-destructive">
      {translate(message)}
    </p>
  ) : null;
};

type DealActionContentProps = Omit<
  ComponentProps<typeof DealDialogContent>,
  "title" | "onSubmit" | "children"
> &
  Pick<FormProps, "record"> & {
    onSubmit: (values: FieldValues) => void;
    title: string;
    submitLabel?: string;
    errorKey?: string;
    isPending?: boolean;
    children: ReactNode;
  };

export const DealActionContent = ({
  title,
  submitLabel,
  record,
  onSubmit,
  errorKey,
  isPending = false,
  children,
  ...props
}: DealActionContentProps) => {
  const translate = useTranslate();
  return (
    <DealDialogContent {...props}>
      <Form
        record={record}
        onSubmit={onSubmit}
        noValidate
        disableInvalidFormNotification
        className="flex flex-col gap-4"
      >
        <DialogTitle>{title}</DialogTitle>
        {children}
        <DealActionError message={errorKey} />
        <DealDialogActions>
          <Button
            type="submit"
            size="lg"
            disabled={isPending}
            focusableWhenDisabled
            aria-busy={isPending || undefined}
          >
            {isPending && (
              <RefreshCw className="animate-spin motion-reduce:animate-none" />
            )}
            {submitLabel ?? translate("ra.action.save")}
          </Button>
        </DealDialogActions>
      </Form>
    </DealDialogContent>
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
