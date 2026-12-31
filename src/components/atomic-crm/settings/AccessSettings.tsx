import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RotateCcw, UserX } from "lucide-react";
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
import { useRef, useState } from "react";
import type { FieldValues } from "react-hook-form";

import { BooleanInput } from "@/components/admin/boolean-input";
import { TextInput } from "@/components/admin/text-input";
import { Button } from "@/components/ui/button";

import {
  isSupabaseBackend,
  useRejectExpiredSession,
} from "../companies/useAccountLinks";
import { AlertBanner } from "../misc/redesign/AlertBanner";
import { FormRow } from "../misc/redesign/FormSection";
import { ListSkeleton } from "../misc/redesign/ListSkeleton";
import { StatusChip } from "../misc/redesign/StatusChip";
import {
  fetchWorkspaceRoster,
  formatWorkspaceAccessError,
  type WorkspaceMember,
} from "../providers/supabase/workspace-access";
import type { CrmDataProvider } from "../providers/types";
import type { SalesFormData } from "../types";
import { SettingsCard, SettingsRow, SettingsRows } from "./SettingsCard";

const ROSTER_QUERY_KEY = ["workspace-roster"];

const STATUS_MEANINGS = {
  invited: "pending",
  active: "approved",
  revoked: "rejected",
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
    <SettingsCard
      id="access"
      title={translate("crm.settings.sections.access")}
      description={translate("crm.settings.access.description")}
      headingRef={headingRef}
    >
      {error && (
        <AlertBanner
          tone="error"
          action={
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                focusHeading();
                refetch();
              }}
            >
              <RotateCcw />
              {translate("crm.common.retry")}
            </Button>
          }
        >
          {translate(
            formatWorkspaceAccessError(error, "crm.settings.access.errors.load")
              .message,
          )}
        </AlertBanner>
      )}
      {isPending && (
        <ListSkeleton aria-label={translate("crm.settings.access.loading")} />
      )}
      {members?.length === 0 && (
        <p className="text-muted-foreground">
          {translate("crm.settings.access.empty")}
        </p>
      )}
      {members && members.length > 0 && (
        <SettingsRows>
          {members.map((member) => (
            <MemberItem
              key={member.saleId}
              member={member}
              canManage={canManage}
              onRevoked={focusHeading}
            />
          ))}
        </SettingsRows>
      )}
      {members && canManage && <InviteMember onInvited={focusHeading} />}
    </SettingsCard>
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
    <SettingsRow className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2">
      <div className="min-w-0 wrap-anywhere">
        <p className="font-medium">{name}</p>
        <p className="text-muted-foreground">{member.email}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {member.administrator && (
          <StatusChip
            meaning="tag"
            label={translate("crm.settings.access.admin")}
          />
        )}
        {member.isApprover && (
          <StatusChip
            meaning="tag"
            label={translate("crm.settings.access.approver")}
          />
        )}
        <StatusChip
          meaning={STATUS_MEANINGS[member.status]}
          label={translate(`crm.settings.access.${member.status}`)}
        />
        {isRevocable && (
          <RevokeButton member={member} name={name} onRevoked={onRevoked} />
        )}
      </div>
    </SettingsRow>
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
    // The roster may be stale, so send nothing from it but the member's id.
    mutationFn: () =>
      dataProvider.salesUpdate(member.saleId, { disabled: true }),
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
        variant="secondary"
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
      className="flex flex-col items-start gap-4 border-t pt-4"
      onSubmit={(values: FieldValues) => mutate(values as SalesFormData)}
    >
      <h3 className="text-[15px] font-semibold">
        {translate("crm.settings.access.invite_title")}
      </h3>
      <FormRow className="w-full items-start">
        <TextInput
          source="first_name"
          label="resources.sales.fields.first_name"
          validate={VALIDATE_REQUIRED}
          helperText={false}
          className="flex-[1_1_220px]"
        />
        <TextInput
          source="last_name"
          label="resources.sales.fields.last_name"
          validate={VALIDATE_REQUIRED}
          helperText={false}
          className="flex-[1_1_220px]"
        />
      </FormRow>
      <TextInput
        source="email"
        label="resources.sales.fields.email"
        validate={VALIDATE_EMAIL}
        helperText={false}
        className="w-full"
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
      <Button
        type="submit"
        variant="secondary"
        disabled={isPending}
        focusableWhenDisabled
      >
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
    <p role="alert" className="w-full text-sm leading-[1.45] text-destructive">
      {translate(message, args)}
    </p>
  );
};
