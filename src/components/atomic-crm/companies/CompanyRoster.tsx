import {
  ListContextProvider,
  ResourceContextProvider,
  useList,
  useListContext,
  useTranslate,
  type Identifier,
  type SortPayload,
} from "ra-core";
import { useRef, type ReactNode } from "react";

import { ReferenceManyField } from "@/components/admin/reference-many-field";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { formatMembershipRole } from "../providers/supabase/account-roster";
import { LoadError } from "./AccountLinks";
import { isSupabaseBackend } from "./useAccountLinks";
import { useCompanyRoster, type RosterContact } from "./useCompanyRoster";

const ROSTER_SORT: SortPayload = { field: "last_name", order: "ASC" };

// The keys drop the previous company's contacts, which both lists otherwise keep
// while the next roster loads or after it fails.
export const CompanyRoster = ({
  companyId,
  children,
}: {
  companyId: Identifier;
  children: ReactNode;
}) =>
  isSupabaseBackend() ? (
    <AccountRoster key={companyId} companyId={companyId}>
      {children}
    </AccountRoster>
  ) : (
    <ReferenceManyField
      key={companyId}
      reference="contacts_summary"
      target="company_id"
      sort={ROSTER_SORT}
      loading={false}
      error={false}
      empty={false}
    >
      {children}
    </ReferenceManyField>
  );

const AccountRoster = ({
  companyId,
  children,
}: {
  companyId: Identifier;
  children: ReactNode;
}) => {
  const { data, error, isPending, refetch } = useCompanyRoster(companyId);
  const list = useList<RosterContact>({
    data,
    error,
    isPending,
    resource: "contacts",
    sort: ROSTER_SORT,
  });
  return (
    <ResourceContextProvider value="contacts">
      <ListContextProvider value={{ ...list, refetch }}>
        {children}
      </ListContextProvider>
    </ResourceContextProvider>
  );
};

export const CompanyRosterStatus = () => {
  const translate = useTranslate();
  const containerRef = useRef<HTMLDivElement>(null);
  const { error, isPending, refetch, total } = useListContext<RosterContact>();

  return (
    <div ref={containerRef} tabIndex={-1}>
      {error && (
        <LoadError
          message={translate("resources.contacts.list.error_loading")}
          onRetry={() => {
            // Retry disappears once used, which would lose the keyboard focus.
            containerRef.current?.focus();
            refetch();
          }}
        />
      )}
      {isPending && (
        <div
          role="status"
          aria-label={translate("crm.common.loading")}
          className="flex flex-col gap-2"
        >
          <Skeleton className="h-12" />
          <Skeleton className="h-12" />
        </div>
      )}
      {total === 0 && (
        <p className="py-2 text-muted-foreground">
          {translate("resources.contacts.empty.title")}
        </p>
      )}
    </div>
  );
};

export const MembershipRole = ({ contact }: { contact: RosterContact }) =>
  contact.membershipRole ? (
    <Badge variant="secondary" className="max-w-full shrink">
      <span className="truncate">
        {formatMembershipRole(contact.membershipRole)}
      </span>
    </Badge>
  ) : null;
