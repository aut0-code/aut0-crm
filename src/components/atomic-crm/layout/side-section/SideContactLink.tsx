import type { Identifier } from "ra-core";
import { Link } from "react-router";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

import { Avatar } from "../../contacts/Avatar";
import { useContactLabel } from "../../contacts/useContactLabel";
import type { Contact } from "../../types";

const AVATAR_SIZE = 28;
const ROW =
  "flex min-h-11 items-center gap-[10px] rounded-lg py-1 pr-[10px] pl-3";
const LINES = "flex min-w-0 flex-1 flex-col leading-[1.45]";
const NAME_LINE = "text-[14px]";
const PRACTICE_LINE = "text-[12.5px]";
const PLACEHOLDER = "bg-(--side-control)";

export const SideContactLink = ({
  contact,
  state,
  isCurrent = false,
}: {
  contact: Contact;
  /** Router state of the contact page. */
  state?: unknown;
  isCurrent?: boolean;
}) => {
  const getLabel = useContactLabel();
  return (
    <Link
      to={`/contacts/${contact.id}/show`}
      state={state}
      aria-current={isCurrent ? "page" : undefined}
      className={cn(
        ROW,
        "no-underline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
        isCurrent ? "bg-(--side-active)" : "hover:bg-(--side-hover)",
      )}
    >
      <span aria-hidden className="inline-flex shrink-0">
        <Avatar record={contact} width={AVATAR_SIZE} height={AVATAR_SIZE} />
      </span>
      <span className={LINES}>
        <span
          className={cn(
            NAME_LINE,
            "wrap-anywhere",
            isCurrent
              ? "font-medium text-(--side-strong)"
              : "text-(--side-text)",
          )}
        >
          {getLabel(contact)}
        </span>
        {contact.company_name && (
          <span className={cn(PRACTICE_LINE, "truncate text-(--side-label)")}>
            {contact.company_name}
          </span>
        )}
      </span>
    </Link>
  );
};

export const SideContactPlaceholders = ({
  ids,
  label,
}: {
  ids: Identifier[];
  label: string;
}) => (
  <div
    role="status"
    aria-busy
    aria-label={label}
    className="flex flex-col gap-[2px]"
  >
    {ids.map((id) => (
      <div key={id} className={ROW}>
        <Skeleton className={cn(PLACEHOLDER, "size-7 rounded-full")} />
        <div className={LINES}>
          <div className={NAME_LINE}>
            <Skeleton className={cn(PLACEHOLDER, "inline-block h-2.5 w-24")} />
          </div>
          <div className={PRACTICE_LINE}>
            <Skeleton className={cn(PLACEHOLDER, "inline-block h-2 w-32")} />
          </div>
        </div>
      </div>
    ))}
  </div>
);
