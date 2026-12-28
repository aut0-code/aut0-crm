import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { UserX } from "lucide-react";
import {
  email,
  Form,
  required,
  useCanAccess,
  useDataProvider,
  useGetIdentity,
  useNotify,
  useTranslate,
} from "ra-core";
import { useId, useRef, useState } from "react";
import type { FieldValues } from "react-hook-form";

import { BooleanInput } from "@/components/admin/boolean-input";
import { TextInput } from "@/components/admin/text-input";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

import { LoadError } from "../companies/AccountLinks";
import {
  isSupabaseBackend,
  useRejectExpiredSession,
} from "../companies/useAccountLinks";
import {
  fetchWorkspaceRoster,
  formatWorkspaceAccessError,
  type WorkspaceMember,
} from "../providers/supabase/workspace-access";
import type { CrmDataProvider } from "../providers/types";
import type { SalesFormData } from "../types";

const ROSTER_QUERY_KEY = ["workspace-roster"];

const STATUS_VARIANTS = {
  invited: "outline",
  active: "secondary",
  revoked: "destructive",
} as const;

const VALIDATE_REQUIRED = required();
const VALIDATE_EMAIL = [required(), email()];

const getMemberName = ({ firstName, lastName, email }: WorkspaceMember) =>
  `${firstName} ${lastName}`.trim() || email;

const useWorkspaceRoster = () => {
  const rejectExpiredSession = useRejectExpiredSession();
  return useQuery({
    queryKey: ROSTER_QUERY_KEY,
    queryFn: () => fetchWorkspaceRoster().catch(rejectExpiredSession),
    staleTime: 0,
    refetchOnMount: "always",
    retry: false,
    meta: { persist: false },
  });
};

const useRefreshRoster = () => {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: ROSTER_QUERY_KEY });
};

export const AccessSettings = () =>
  isSupabaseBackend() ? <WorkspaceAccess /> : null;

const WorkspaceAccess = () => {
  const translate = useTranslate();
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const { data: members, error, isPending, refetch } = useWorkspaceRoster();
  const { canAccess: canManage = false } = useCanAccess({
    resource: "sales",
    action: "create",
  });
  // Retry, Revoke and the invitation fields are replaced once used, which would
  // lose the keyboard focus.
  const focusHeading = () => headingRef.current?.focus();

  return (
    <section id="access" aria-labelledby={headingId}>
      <Card>
        <CardContent className="space-y-4">
          <div>
            <h2
              id={headingId}
              ref={headingRef}
              tabIndex={-1}
              className="text-xl font-semibold text-muted-foreground"
            >
              {translate("crm.settings.sections.access")}
            </h2>
            <p className="text-muted-foreground">
              {translate("crm.settings.access.description")}
            </p>
          </div>
          {error && (
            <LoadError
              message={translate(
                formatWorkspaceAccessError(
                  error,
                  "crm.settings.access.errors.load",
                ).message,
              )}
              onRetry={() => {
                focusHeading();
                refetch();
              }}
            />
          )}
          {isPending && (
            <div
              role="status"
              aria-label={translate("crm.settings.access.loading")}
              className="space-y-2"
            >
              <Skeleton className="h-12" />
              <Skeleton className="h-12" />
            </div>
          )}
          {members?.length === 0 && (
            <p className="text-muted-foreground">
              {translate("crm.settings.access.empty")}
            </p>
          )}
          {members && members.length > 0 && (
            <ul className="divide-y">
              {members.map((member) => (
                <MemberItem
                  key={member.saleId}
                  member={member}
                  canManage={canManage}
                  onRevoked={focusHeading}
                />
              ))}
            </ul>
          )}
          {members && canManage && <InviteMember onInvited={focusHeading} />}
        </CardContent>
      </Card>
    </section>
  );
};

const MemberItem = ({
  member,
  canManage,
  onRevoked,
}: {
  member: WorkspaceMember;
  canManage: boolean;
  onRevoked: () => void;
}) => {
  const translate = useTranslate();
  const { identity } = useGetIdentity();
  const name = getMemberName(member);
  const isRevocable =
    canManage &&
    member.status !== "revoked" &&
    identity != null &&
    String(identity.id) !== String(member.saleId);

  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
      <div className="min-w-0 wrap-anywhere">
        <p className="font-medium text-foreground">{name}</p>
        <p className="text-muted-foreground">{member.email}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {member.administrator && (
          <Badge>{translate("crm.settings.access.admin")}</Badge>
        )}
        {member.isApprover && (
          <Badge>{translate("crm.settings.access.approver")}</Badge>
        )}
        <Badge variant={STATUS_VARIANTS[member.status]}>
          {translate(`crm.settings.access.${member.status}`)}
        </Badge>
        {isRevocable && (
          <RevokeButton member={member} name={name} onRevoked={onRevoked} />
        )}
      </div>
    </li>
  );
};

const RevokeButton = ({
  member,
  name,
  onRevoked,
}: {
  member: WorkspaceMember;
  name: string;
  onRevoked: () => void;
}) => {
  const translate = useTranslate();
  const notify = useNotify();
  const dataProvider = useDataProvider<CrmDataProvider>();
  const refreshRoster = useRefreshRoster();
  const { error, isPending, mutate } = useMutation({
    mutationFn: () =>
      dataProvider.salesUpdate(member.saleId, {
        email: member.email,
        first_name: member.firstName,
        last_name: member.lastName,
        administrator: member.administrator,
        disabled: true,
      }),
    onSuccess: () => {
      onRevoked();
      notify("crm.settings.access.revoke_success", { messageArgs: { name } });
    },
    onSettled: refreshRoster,
  });

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-label={translate("crm.settings.access.revoke_member", { name })}
        disabled={isPending}
        focusableWhenDisabled
        onClick={() => mutate()}
      >
        <UserX />
        {translate("crm.settings.access.revoke")}
      </Button>
      {error && (
        <ChangeError
          error={error}
          fallbackMessage="crm.settings.access.errors.revoke"
        />
      )}
    </>
  );
};

const InviteMember = ({ onInvited }: { onInvited: () => void }) => {
  const translate = useTranslate();
  const notify = useNotify();
  const dataProvider = useDataProvider<CrmDataProvider>();
  const refreshRoster = useRefreshRoster();
  const [invitationCount, setInvitationCount] = useState(0);
  const { error, isPending, mutate } = useMutation({
    mutationFn: (invitation: SalesFormData) =>
      dataProvider.salesCreate({ ...invitation, disabled: false }),
    onSuccess: (_, { first_name, last_name }) => {
      onInvited();
      setInvitationCount((count) => count + 1);
      notify("crm.settings.access.invite_success", {
        messageArgs: { name: `${first_name} ${last_name}` },
      });
    },
    onSettled: refreshRoster,
  });

  return (
    <Form
      key={invitationCount}
      className="space-y-4 border-t pt-4"
      onSubmit={(values: FieldValues) => mutate(values as SalesFormData)}
    >
      <h3 className="text-lg font-medium text-muted-foreground">
        {translate("crm.settings.access.invite_title")}
      </h3>
      <div className="grid items-start gap-4 md:grid-cols-2">
        <TextInput
          source="first_name"
          label="resources.sales.fields.first_name"
          validate={VALIDATE_REQUIRED}
          helperText={false}
        />
        <TextInput
          source="last_name"
          label="resources.sales.fields.last_name"
          validate={VALIDATE_REQUIRED}
          helperText={false}
        />
      </div>
      <TextInput
        source="email"
        label="resources.sales.fields.email"
        validate={VALIDATE_EMAIL}
        helperText={false}
      />
      <BooleanInput
        source="administrator"
        label="resources.sales.fields.administrator"
        helperText={false}
      />
      {error && (
        <ChangeError
          error={error}
          fallbackMessage="crm.settings.access.errors.invite"
        />
      )}
      <Button type="submit" disabled={isPending} focusableWhenDisabled>
        {translate("crm.settings.access.invite")}
      </Button>
    </Form>
  );
};

const ChangeError = ({
  error,
  fallbackMessage,
}: {
  error: Error;
  fallbackMessage: string;
}) => {
  const translate = useTranslate();
  const { message, args } = formatWorkspaceAccessError(error, fallbackMessage);
  return (
    <p role="alert" className="w-full text-destructive">
      {translate(message, args)}
    </p>
  );
};
