import type { ReactNode } from "react";
import { Form, required, useTranslate } from "ra-core";
import type { FieldValues, SubmitHandler } from "react-hook-form";
import { Link } from "react-router";

import { TextInput } from "@/components/admin/text-input";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Avatar } from "../contacts/Avatar";
import { AlertBanner } from "../misc/redesign/AlertBanner";
import { config } from "../root/config";
import { isOutsideGoogleDomain, type Invitee } from "./invitation";

const AVATAR_SIZE = 36;
const ACTION_CLASS = "h-[46px] w-full leading-none";

const Heading = ({
  title,
  subtitle,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
}) => (
  <div className="flex flex-col gap-1.5 pb-1.5">
    <h1 className="text-[30px] leading-[1.12] font-semibold tracking-[-0.02em] md:text-[36px]">
      {title}
    </h1>
    {subtitle ? <p className="text-foreground-soft">{subtitle}</p> : null}
  </div>
);

/**
 * Room for the Google button, its hint and the divider, so that the form sits
 * where the design puts it: 46px, two 14px lines and the 16px gaps they add.
 */
const GOOGLE_BLOCK_ROOM = "md:mb-[134.6px]";

const InviteeCard = ({ invitee }: { invitee: Invitee }) => (
  <div
    data-testid="invitee"
    className={cn(
      "flex items-center gap-3 rounded-[10px] bg-muted px-3.5 py-3",
      GOOGLE_BLOCK_ROOM,
    )}
  >
    <span aria-hidden="true" className="flex shrink-0">
      <Avatar record={invitee} width={AVATAR_SIZE} />
    </span>
    <span className="flex min-w-0 flex-col wrap-anywhere">
      <span className="font-medium">
        {[invitee.first_name, invitee.last_name].filter(Boolean).join(" ")}
      </span>
      <span className="text-sm leading-[1.45] text-muted-foreground">
        {invitee.email}
      </span>
    </span>
  </div>
);

export interface PasswordFormProps {
  error?: ReactNode;
  isSaving: boolean;
  onSubmit: (password: string) => void;
}

const validatePasswords = ({ password, confirmPassword }: FieldValues) =>
  password === confirmPassword
    ? {}
    : {
        password: "ra-supabase.validation.password_mismatch",
        confirmPassword: "ra-supabase.validation.password_mismatch",
      };

const PasswordForm = ({
  error,
  isSaving,
  onSubmit,
  submitLabel,
}: PasswordFormProps & { submitLabel: ReactNode }) => {
  const translate = useTranslate();
  const handleSubmit: SubmitHandler<FieldValues> = ({ password }) =>
    onSubmit(password);

  return (
    <>
      {error ? <AlertBanner tone="error">{error}</AlertBanner> : null}
      <Form
        className="flex flex-col gap-4"
        onSubmit={handleSubmit}
        validate={validatePasswords}
      >
        <TextInput
          label={<>{translate("crm.auth.new_password")}</>}
          source="password"
          type="password"
          autoComplete="new-password"
          inputClassName="h-11 text-base"
          validate={required()}
        />
        <TextInput
          label={<>{translate("crm.auth.confirm_password")}</>}
          source="confirmPassword"
          type="password"
          autoComplete="new-password"
          inputClassName="h-11 text-base"
          validate={required()}
        />
        <Button type="submit" className={ACTION_CLASS} disabled={isSaving}>
          {submitLabel}
        </Button>
      </Form>
    </>
  );
};

export const InvitationForm = ({
  invitee,
  ...formProps
}: PasswordFormProps & { invitee: Invitee }) => {
  const translate = useTranslate();

  return (
    <>
      <Heading
        title={translate("crm.auth.join_title")}
        subtitle={translate("crm.auth.join_subtitle")}
      />
      {isOutsideGoogleDomain(invitee.email) ? (
        <p className="text-sm leading-[1.45] text-muted-foreground">
          {translate("crm.auth.google_domain_only", {
            domain: config.googleSignInDomain,
          })}
        </p>
      ) : (
        <InviteeCard invitee={invitee} />
      )}
      <PasswordForm
        {...formProps}
        submitLabel={translate("crm.auth.save_password")}
      />
    </>
  );
};

export const RecoveryForm = (props: PasswordFormProps) => {
  const translate = useTranslate();

  return (
    <>
      <Heading title={translate("ra-supabase.set_password.new_password")} />
      <PasswordForm {...props} submitLabel={translate("ra.action.save")} />
    </>
  );
};

const ExpiredLink = ({
  reason,
  help,
  to,
  action,
}: {
  reason: ReactNode;
  help: ReactNode;
  to: string;
  action: ReactNode;
}) => {
  const translate = useTranslate();

  return (
    <>
      <Heading
        title={translate("crm.auth.link_expired_title")}
        subtitle={reason}
      />
      <p className="text-foreground-soft">{help}</p>
      <Link to={to} className={cn(buttonVariants(), ACTION_CLASS)}>
        {action}
      </Link>
    </>
  );
};

export const ExpiredInvitationLink = () => {
  const translate = useTranslate();

  return (
    <ExpiredLink
      reason={translate("crm.auth.link_expired_reason")}
      help={translate("crm.auth.link_expired_help")}
      to="/login"
      action={translate("crm.auth.go_to_sign_in")}
    />
  );
};

export const ExpiredRecoveryLink = () => {
  const translate = useTranslate();

  return (
    <ExpiredLink
      reason={translate("crm.auth.recovery_expired_reason")}
      help={translate("crm.auth.recovery_expired_help")}
      to="/forgot-password"
      action={translate("crm.auth.request_new_link")}
    />
  );
};

export const UnavailableLink = ({ onRetry }: { onRetry: () => void }) => {
  const translate = useTranslate();

  return (
    <AlertBanner
      tone="error"
      action={
        <Button variant="outline" onClick={onRetry}>
          {translate("crm.common.retry")}
        </Button>
      }
    >
      {translate("crm.auth.link_unavailable")}
    </AlertBanner>
  );
};
