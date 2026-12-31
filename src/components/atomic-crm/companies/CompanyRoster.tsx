import { useQuery } from "@tanstack/react-query";
import { differenceInCalendarDays, parseISO } from "date-fns";
import chunk from "lodash/chunk";
import sortBy from "lodash/sortBy";
import { RefreshCw, Stethoscope } from "lucide-react";
import {
  ListContextProvider,
  ResourceContextProvider,
  useDataProvider,
  useList,
  useListContext,
  useTranslate,
  type Identifier,
  type ListControllerResult,
  type SortPayload,
} from "ra-core";
import { useRef, type ReactNode } from "react";
import { Link, useLocation } from "react-router";

import { ReferenceManyField } from "@/components/admin/reference-many-field";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Avatar } from "../contacts/Avatar";
import { CONTACT_STATUS_MEANINGS } from "../contacts/contactModel";
import { AlertBanner } from "../misc/redesign/AlertBanner";
import { EmptyState } from "../misc/redesign/EmptyState";
import { ListSkeleton } from "../misc/redesign/ListSkeleton";
import { StatusChip } from "../misc/redesign/StatusChip";
import { TableShell } from "../misc/redesign/TableShell";
import { useDateLabel } from "../misc/redesign/useDateLabel";
import { formatMembershipRole } from "../providers/supabase/account-roster";
import { useConfigurationContext } from "../root/ConfigurationContext";
import type { Contact, ProspectChannelStatus } from "../types";
import { isSupabaseBackend, useRejectExpiredSession } from "./useAccountLinks";
import { useCompanyRoster, type RosterContact } from "./useCompanyRoster";

const ROSTER_SORT: SortPayload = { field: "last_seen", order: "DESC" };
// Keeps the id list of a request short enough for a URL.
const ID_CHUNK_SIZE = 200;
const WRAPPING_CHIP = "h-auto min-h-6 whitespace-normal wrap-break-word";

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

// useList ranks a missing date above every real one, in either order.
const putMissingDatesLast = (
  list: ListControllerResult<RosterContact>,
): ListControllerResult<RosterContact> =>
  list.data && list.sort.field === "last_seen"
    ? { ...list, data: sortBy(list.data, ({ last_seen }) => !last_seen) }
    : list;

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
      <ListContextProvider value={{ ...putMissingDatesLast(list), refetch }}>
        {children}
      </ListContextProvider>
    </ResourceContextProvider>
  );
};

export const RetryBanner = ({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}) => {
  const translate = useTranslate();
  return (
    <AlertBanner
      tone="error"
      action={
        <Button type="button" variant="secondary" onClick={onRetry}>
          <RefreshCw aria-hidden />
          {translate("crm.common.retry")}
        </Button>
      }
    >
      {message}
    </AlertBanner>
  );
};

export const CompanyRosterStatus = () => {
  const translate = useTranslate();
  const containerRef = useRef<HTMLDivElement>(null);
  const { error, isPending, refetch, total } = useListContext<RosterContact>();

  return (
    <div ref={containerRef} tabIndex={-1} className="mb-3 empty:mb-0">
      {error && (
        <RetryBanner
          message={translate("resources.contacts.list.error_loading")}
          onRetry={() => {
            // Retry disappears once used, which would lose the keyboard focus.
            containerRef.current?.focus();
            refetch();
          }}
        />
      )}
      {isPending && (
        <ListSkeleton aria-label={translate("crm.common.loading")} />
      )}
      {!isPending && !error && total === 0 && (
        <EmptyState
          icon={Stethoscope}
          title={translate("resources.contacts.empty.title")}
          description={translate("crm.companies.contacts.empty_description")}
        />
      )}
    </div>
  );
};

type ReachByContact = Record<string, ProspectChannelStatus | undefined>;

const useContactsReach = (contacts: RosterContact[]) => {
  const dataProvider = useDataProvider();
  const rejectExpiredSession = useRejectExpiredSession();
  const ids = contacts.map(({ id }) => String(id)).sort();

  const fetchReach = async (): Promise<ReachByContact> => {
    const pages = await Promise.all(
      chunk(ids, ID_CHUNK_SIZE).map((chunkIds) =>
        dataProvider.getList<Contact>("contacts", {
          filter: { "id@in": `(${chunkIds.join(",")})` },
          pagination: { page: 1, perPage: ID_CHUNK_SIZE },
          sort: { field: "id", order: "ASC" },
          meta: { prospect: true },
        }),
      ),
    );
    return Object.fromEntries(
      pages
        .flatMap(({ data }) => data)
        .map(({ id, prospect }) => [id, prospect?.channel_status]),
    );
  };

  return useQuery({
    queryKey: ["company-contacts-reach", ids],
    queryFn: () => fetchReach().catch(rejectExpiredSession),
    enabled: ids.length > 0 && isSupabaseBackend(),
  });
};

const treatAnyChannelAsDirect = ({
  email_jsonb,
  phone_jsonb,
}: Contact): ProspectChannelStatus =>
  email_jsonb?.length || phone_jsonb?.length ? "direct" : "none";

export const CompanyContactsTable = ({
  companyName,
  limit,
  viewAllTo,
}: {
  companyName: string;
  limit?: number;
  viewAllTo?: string;
}) => {
  const translate = useTranslate();
  const containerRef = useRef<HTMLDivElement>(null);
  const { data = [], total = 0 } = useListContext<RosterContact>();
  const contacts = data.slice(0, limit);
  const { data: reach, isError, refetch } = useContactsReach(contacts);
  if (!contacts.length) return null;

  const getReach = (contact: RosterContact) => {
    if (!isSupabaseBackend()) return treatAnyChannelAsDirect(contact);
    return isError ? undefined : reach?.[contact.id];
  };

  return (
    <div
      ref={containerRef}
      tabIndex={-1}
      className="@container flex flex-col items-start gap-3"
    >
      {isError && (
        <RetryBanner
          message={translate("crm.companies.contacts.reach_error")}
          onRetry={() => {
            containerRef.current?.focus();
            refetch();
          }}
        />
      )}
      <TableShell
        label={translate("crm.companies.contacts.table_label", {
          name: companyName,
        })}
        columns={[
          {
            id: "name",
            header: translate("crm.companies.contacts.name"),
            width: "42%",
          },
          {
            id: "reach",
            header: translate("crm.companies.contacts.reach.title"),
            width: "22%",
          },
          {
            id: "status",
            header: translate("crm.companies.contacts.status"),
            width: "18%",
          },
          {
            id: "last_activity",
            header: translate("crm.companies.contacts.last_activity"),
            width: "18%",
          },
        ]}
        className={cn(FIT_CHIPS_WHEN_NARROW, NARROW_COLUMNS)}
        data-region="contacts"
      >
        {contacts.map((contact) => (
          <ContactRow
            key={contact.id}
            contact={contact}
            reach={getReach(contact)}
          />
        ))}
      </TableShell>
      {viewAllTo && total > contacts.length && (
        <Link to={viewAllTo} className="text-[14px] font-medium text-link">
          {translate("crm.companies.contacts.view_all", { total })}
        </Link>
      )}
    </div>
  );
};

const FIT_CHIPS_WHEN_NARROW = "@max-2xl:table-auto";
const NARROW_COLUMNS = cn(
  "@max-md:[&_:is(th,td):is(:nth-child(2),:nth-child(4))]:hidden",
  "@max-md:[&_thead_th:first-child]:w-auto!",
  "@max-md:[&_thead_th:nth-child(3)]:w-32!",
);
const NAME_LINE = "truncate @max-2xl:whitespace-normal @max-2xl:wrap-anywhere";

const ContactRow = ({
  contact,
  reach,
}: {
  contact: RosterContact;
  reach: ProspectChannelStatus | undefined;
}) => {
  const translate = useTranslate();
  const location = useLocation();
  const { noteStatuses } = useConfigurationContext();
  const status = noteStatuses.find(({ value }) => value === contact.status);

  return (
    <tr>
      <th scope="row">
        <Link
          to={`/contacts/${contact.id}/show`}
          state={{ from: location.pathname }}
          className="flex items-center gap-[11px]"
        >
          <span aria-hidden className="shrink-0">
            <Avatar record={contact} width={36} />
          </span>
          <span className="flex min-w-0 flex-col gap-px">
            <span className={cn(NAME_LINE, "font-medium")}>
              {[contact.first_name, contact.last_name]
                .filter(Boolean)
                .join(" ")}
            </span>
            {contact.title && (
              <span
                className={cn(NAME_LINE, "text-[13.5px] text-muted-foreground")}
              >
                {contact.title}
              </span>
            )}
            <MembershipRole contact={contact} />
          </span>
        </Link>
      </th>
      <td>
        {reach && (
          <StatusChip
            meaning={reach}
            label={translate(`crm.companies.contacts.reach.${reach}`)}
            className={WRAPPING_CHIP}
          />
        )}
      </td>
      <td>
        <StatusChip
          meaning={CONTACT_STATUS_MEANINGS[contact.status] ?? "tag"}
          label={status?.label ?? contact.status}
          className={WRAPPING_CHIP}
        />
      </td>
      <td>
        <LastActivity date={contact.last_seen} />
      </td>
    </tr>
  );
};

const LastActivity = ({ date }: { date: string | null }) => {
  const translate = useTranslate();
  const formatDate = useDateLabel();
  if (!date) return null;

  const isToday = differenceInCalendarDays(new Date(), parseISO(date)) === 0;
  return (
    <span className="text-foreground-soft">
      {isToday
        ? translate("crm.companies.contacts.today")
        : formatDate(date, { kind: "event" })}
    </span>
  );
};

export const MembershipRole = ({ contact }: { contact: RosterContact }) =>
  contact.membershipRole ? (
    <StatusChip
      meaning="tag"
      label={formatMembershipRole(contact.membershipRole)}
      className={cn(WRAPPING_CHIP, "mt-1 max-w-full self-start")}
    />
  ) : null;
