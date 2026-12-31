import { ChevronLeft, ChevronRight, type LucideIcon } from "lucide-react";
import { type FilterPayload, useTranslate } from "ra-core";
import { useEffect, useRef } from "react";
import { Link, useNavigate } from "react-router";
import { cn } from "@/lib/utils";

import {
  SideContactLink,
  SideContactPlaceholders,
  SideSection,
} from "../layout/side-section";
import { useConfigurationContext } from "../root/ConfigurationContext";
import {
  useContactListNavigation,
  useContactListState,
  useStoredContactListParams,
} from "./useContactListNavigation";

const PLACEHOLDER_ROWS = [1, 2, 3, 4, 5];

type NavigatorRow = ReturnType<typeof useContactListNavigation>["rows"][number];

const toRecordPath = ({ contact }: NavigatorRow) =>
  `/contacts/${contact.id}/show`;

/** The list a contact was opened from, in the side menu of its record page. */
export const ContactListNavigator = () => {
  const openedIndex = useContactListState();
  if (openedIndex === undefined) return null;
  return <ContactListSection openedIndex={openedIndex} />;
};

const ContactListSection = ({ openedIndex }: { openedIndex: number }) => {
  const translate = useTranslate();
  const title = useListTitle();
  const { rows, currentId, previous, next, isPending } =
    useContactListNavigation(openedIndex);
  const rowsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    rowsRef.current
      ?.querySelector('[aria-current="page"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [currentId]);

  return (
    <SideSection
      title={title}
      label={translate("crm.contacts.side.label")}
      actions={
        <span className="flex shrink-0 gap-[2px]">
          <StepButton
            label={translate("crm.contacts.navigator.previous")}
            Icon={ChevronLeft}
            target={previous}
          />
          <StepButton
            label={translate("crm.contacts.navigator.next")}
            Icon={ChevronRight}
            target={next}
          />
        </span>
      }
    >
      {isPending && (
        <SideContactPlaceholders
          ids={PLACEHOLDER_ROWS}
          label={translate("crm.contacts.navigator.loading")}
        />
      )}
      {rows.length > 0 && (
        <div
          ref={rowsRef}
          className="flex shrink! scroll-py-11 flex-col gap-[2px] overflow-y-auto *:shrink-0"
        >
          {rows.map((row) => (
            <SideContactLink
              key={row.contact.id}
              contact={row.contact}
              state={row.state}
              isCurrent={row.contact.id === currentId}
            />
          ))}
        </div>
      )}
      <Link
        to="/contacts"
        className="px-3 text-[13.5px] font-medium text-(--side-accent) no-underline"
      >
        {translate("crm.contacts.navigator.back")}
      </Link>
    </SideSection>
  );
};

const StepButton = ({
  label,
  Icon,
  target,
}: {
  label: string;
  Icon: LucideIcon;
  target?: NavigatorRow;
}) => {
  const navigate = useNavigate();
  return (
    <button
      type="button"
      aria-label={label}
      aria-disabled={!target}
      onClick={() =>
        target && navigate(toRecordPath(target), { state: target.state })
      }
      className={cn(
        "inline-flex size-7 items-center justify-center rounded-[6px] border-0 bg-transparent text-(--side-text) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
        target ? "cursor-pointer hover:bg-(--side-hover)" : "cursor-default",
      )}
    >
      <Icon aria-hidden size={16} strokeWidth={1.75} />
    </button>
  );
};

const getAppliedFilters = (filter: FilterPayload) =>
  Object.entries(filter).filter(
    ([, value]) => value !== undefined && value !== null && value !== "",
  );

const useListTitle = () => {
  const translate = useTranslate();
  const { noteStatuses } = useConfigurationContext();
  const { filter } = useStoredContactListParams();
  const [firstFilter, ...otherFilters] = getAppliedFilters(filter);
  if (!firstFilter) return translate("crm.contacts.title");

  const [key, value] = firstFilter;
  const status =
    key === "status" && otherFilters.length === 0
      ? noteStatuses.find((noteStatus) => noteStatus.value === value)
      : undefined;
  return status
    ? translate("crm.contacts.navigator.status_title", { status: status.label })
    : translate("crm.contacts.navigator.filtered_title");
};
