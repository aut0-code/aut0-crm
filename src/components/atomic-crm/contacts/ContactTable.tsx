import { difference, union } from "lodash";
import {
  type Identifier,
  RecordContextProvider,
  useListContext,
  useTranslate,
} from "ra-core";
import {
  type ChangeEvent,
  type ComponentProps,
  type MouseEvent,
  type ReactNode,
  useRef,
} from "react";
import { Link, useHref, useNavigate } from "react-router";
import { ReferenceField } from "@/components/admin/reference-field";
import { cn } from "@/lib/utils";

import { StatusChip, type ChipMeaning } from "../misc/redesign/StatusChip";
import { TableShell } from "../misc/redesign/TableShell";
import { useDateLabel } from "../misc/redesign/useDateLabel";
import { useConfigurationContext } from "../root/ConfigurationContext";
import type { Contact } from "../types";
import { Avatar } from "./Avatar";
import { ProspectOutreachLink } from "./ProspectOutreachLink";
import { useContactLabel } from "./useContactLabel";
import type {
  ContactListPlace,
  ContactListQuery,
  ContactListState,
} from "./useContactListNavigation";

const STATUS_MEANINGS: Record<string, ChipMeaning> = {
  cold: "cold",
  warm: "warm",
  hot: "hot",
  "in-contract": "in-contract",
};
const CUSTOM_STATUS_MEANING: ChipMeaning = "cold";

// Below 1060 px, the percentages of the board cut off the chips and the outreach link.
const COMPACT_CELLS =
  "@max-[1060px]:[&_tbody_:is(td,th)]:px-1.5 @max-[1060px]:[&_thead_th]:px-1.5";
const HIDDEN_WHEN_NARROW = "@max-[700px]:hidden";

const ROW_CONTROLS = "a, button, input, label";
const MIDDLE_BUTTON = 1;

export const ContactTable = ({ contacts }: { contacts: Contact[] }) => {
  const translate = useTranslate();
  const { page, perPage, sort, filterValues, displayedFilters } =
    useListContext();
  const listQuery: ContactListQuery = {
    filter: filterValues,
    displayedFilters,
    sort: sort.field,
    order: sort.order,
    page,
    perPage,
  };
  const { selectedIds, onSelect, toggleItem } = useRowSelection(contacts);
  const pageIds = contacts.map(({ id }) => id);
  const selectedCount = pageIds.filter((id) => selectedIds.includes(id)).length;
  const isPageSelected = selectedCount === pageIds.length;

  const columns = [
    {
      id: "name",
      width: "26%",
      className: "@max-[1060px]:w-auto!",
      header: (
        <SelectionCell
          label={translate("crm.contacts.table.select_all")}
          checked={isPageSelected}
          isIndeterminate={selectedCount > 0 && !isPageSelected}
          onChange={() =>
            onSelect(
              isPageSelected
                ? difference(selectedIds, pageIds)
                : union(selectedIds, pageIds),
            )
          }
        >
          {translate("crm.contacts.table.name")}
        </SelectionCell>
      ),
    },
    {
      id: "practice",
      width: "18%",
      className: cn("@max-[900px]:w-[16%]!", HIDDEN_WHEN_NARROW),
      header: translate("crm.contacts.table.practice"),
    },
    {
      id: "reach",
      width: "14%",
      className: "@max-[1060px]:w-[140px]!",
      header: translate("crm.contacts.table.reach"),
    },
    {
      id: "status",
      width: "11%",
      className: "@max-[1060px]:w-[103px]!",
      header: translate("crm.contacts.table.status"),
    },
    {
      id: "follow-ups",
      width: "10%",
      className: cn("@max-[1060px]:w-[8.2%]!", HIDDEN_WHEN_NARROW),
      header: translate("crm.contacts.table.follow_ups"),
    },
    {
      id: "last-activity",
      width: "11%",
      className: cn("@max-[1060px]:w-[11%]!", HIDDEN_WHEN_NARROW),
      header: translate("crm.contacts.table.last_activity"),
    },
    {
      id: "next-step",
      width: "10%",
      className: "@max-[1060px]:w-[100px]!",
      align: "right" as const,
      header: translate("crm.contacts.table.next_step"),
    },
  ];

  return (
    <div className="@container">
      <TableShell
        data-region="table"
        label={translate("crm.contacts.title")}
        columns={columns}
        className={COMPACT_CELLS}
      >
        {contacts.map((contact, index) => (
          <RecordContextProvider key={contact.id} value={contact}>
            <ContactRow
              contact={contact}
              listPlace={{
                query: listQuery,
                index: (page - 1) * perPage + index,
              }}
              isSelected={selectedIds.includes(contact.id)}
              onToggle={toggleItem}
            />
          </RecordContextProvider>
        ))}
      </TableShell>
    </div>
  );
};

const useRowSelection = (contacts: Contact[]) => {
  const { selectedIds, onSelect, onToggleItem } = useListContext<Contact>();
  const lastToggled = useRef<Identifier | null>(null);

  const toggleItem = (id: Identifier, isRange: boolean) => {
    const ids = contacts.map((contact) => contact.id);
    const lastIndex =
      lastToggled.current == null ? -1 : ids.indexOf(lastToggled.current);
    lastToggled.current = id;

    if (!isRange || lastIndex === -1) {
      onToggleItem(id);
      return;
    }
    const index = ids.indexOf(id);
    const range = ids.slice(
      Math.min(lastIndex, index),
      Math.max(lastIndex, index) + 1,
    );
    onSelect(
      selectedIds.includes(id)
        ? difference(selectedIds, range)
        : union(selectedIds, range),
    );
  };

  return { selectedIds, onSelect, toggleItem };
};

const isOnRowControl = (event: MouseEvent) =>
  (event.target as Element).closest(ROW_CONTROLS) !== null;

const isNewTabClick = ({ button, ctrlKey, metaKey, shiftKey }: MouseEvent) =>
  button === MIDDLE_BUTTON || ctrlKey || metaKey || shiftKey;

const preventTextSelectionAndAutoscroll = (event: MouseEvent) => {
  if (isOnRowControl(event)) return;
  if (event.shiftKey || event.button === MIDDLE_BUTTON) event.preventDefault();
};

const ContactRow = ({
  contact,
  listPlace,
  isSelected,
  onToggle,
}: {
  contact: Contact;
  listPlace: ContactListPlace;
  isSelected: boolean;
  onToggle: (id: Identifier, isRange: boolean) => void;
}) => {
  const translate = useTranslate();
  const navigate = useNavigate();
  const dateLabel = useDateLabel();
  const name = useContactLabel()(contact);
  const recordPath = `/contacts/${contact.id}/show`;
  const recordState: ContactListState = { contactList: listPlace };
  const recordHref = useHref(recordPath);

  const openRecord = (event: MouseEvent) => {
    const isSelectingText = !window.getSelection()?.isCollapsed;
    if (isOnRowControl(event) || isSelectingText) return;
    if (isNewTabClick(event)) {
      window.open(recordHref, "_blank", "noopener");
      return;
    }
    navigate(recordPath, { state: recordState });
  };

  return (
    <tr
      className="cursor-pointer"
      onMouseDown={preventTextSelectionAndAutoscroll}
      onClick={openRecord}
      onAuxClick={(event) => {
        if (event.button === MIDDLE_BUTTON) openRecord(event);
      }}
    >
      <th scope="row">
        <SelectionCell
          label={translate("crm.contacts.table.select_one", { name })}
          checked={isSelected}
          onChange={(event) =>
            onToggle(contact.id, (event.nativeEvent as PointerEvent).shiftKey)
          }
        >
          <Link
            to={recordPath}
            state={recordState}
            className="flex min-w-0 items-center gap-[11px] text-inherit no-underline"
          >
            <span aria-hidden className="@max-[900px]:hidden">
              <Avatar width={36} />
            </span>
            <span className="flex min-w-0 flex-col gap-px">
              <span className="truncate font-medium text-foreground">
                {name}
              </span>
              {contact.title && (
                <span className="truncate text-[13.5px] text-muted-foreground">
                  {contact.title}
                </span>
              )}
            </span>
          </Link>
        </SelectionCell>
      </th>
      <td className={HIDDEN_WHEN_NARROW}>
        <ReferenceField
          source="company_id"
          reference="companies"
          link="show"
          className="block truncate"
        />
      </td>
      <td>
        <ContactReachChip contact={contact} />
      </td>
      {/* At some widths, "In contract" needs part of the cell's padding. */}
      <td className="pr-1!">
        <ContactStatusChip status={contact.status} />
      </td>
      <td className={HIDDEN_WHEN_NARROW}>
        {contact.nb_tasks || (
          <Muted>{translate("crm.contacts.table.no_follow_ups")}</Muted>
        )}
      </td>
      <td className={cn("text-foreground-soft", HIDDEN_WHEN_NARROW)}>
        {contact.last_seen &&
          dateLabel(contact.last_seen, { kind: "relative-day" })}
      </td>
      <td className="text-right">
        {contact.prospect?.outreach_channel ? (
          <ProspectOutreachLink
            prospect={contact.prospect}
            className="h-[34px] gap-[7px] px-3.5 leading-none"
          />
        ) : (
          <Muted>{translate("crm.contacts.table.no_next_step")}</Muted>
        )}
      </td>
    </tr>
  );
};

export const ContactReachChip = ({ contact }: { contact: Contact }) => {
  const translate = useTranslate();
  const channelStatus = contact.prospect?.channel_status;
  if (!channelStatus) return null;
  return (
    <StatusChip
      meaning={channelStatus}
      label={translate(`crm.contacts.table.channel_status.${channelStatus}`)}
    />
  );
};

export const ContactStatusChip = ({
  status,
  fallbackLabel = null,
}: {
  status: string | null;
  /** Labels a status that is unset or no longer configured. Without it, that status has no chip. */
  fallbackLabel?: string | null;
}) => {
  const { noteStatuses } = useConfigurationContext();
  const label = noteStatuses.find(({ value }) => value === status)?.label;
  return (
    <StatusChip
      meaning={
        status ? (STATUS_MEANINGS[status] ?? CUSTOM_STATUS_MEANING) : "tag"
      }
      label={label?.trim() ? label : fallbackLabel}
      isTruncated
    />
  );
};

const Muted = ({ children }: { children: ReactNode }) => (
  <span className="text-muted-foreground">{children}</span>
);

const preventRangeTextSelection = (event: MouseEvent) => {
  if (event.shiftKey) event.preventDefault();
};

const SelectionCell = ({
  label,
  isIndeterminate = false,
  children,
  ...props
}: Pick<ComponentProps<"input">, "checked"> & {
  label: string;
  isIndeterminate?: boolean;
  onChange: (event: ChangeEvent<HTMLInputElement>) => void;
  children: ReactNode;
}) => (
  <span className="flex items-center gap-3.5">
    <label
      className="-m-3 shrink-0 cursor-pointer p-3"
      onMouseDown={preventRangeTextSelection}
    >
      <input
        type="checkbox"
        aria-label={label}
        ref={(input) => {
          if (input) input.indeterminate = isIndeterminate;
        }}
        className={cn(
          "m-0 block size-[17px] cursor-pointer accent-brand scheme-light dark:scheme-dark",
          "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
        )}
        {...props}
      />
    </label>
    {children}
  </span>
);
