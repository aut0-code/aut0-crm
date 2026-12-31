import { keepPreviousData } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { useGetList, useNotify, useReference, useTranslate } from "ra-core";
import { useRef, useState } from "react";
import { Link } from "react-router";

import { Button } from "@/components/ui/button";

import {
  COMPANY_CREATED,
  CONTACT_CREATED,
  CONTACT_NOTE_CREATED,
  DEAL_CREATED,
  DEAL_NOTE_CREATED,
} from "../consts";
import { PersonAvatar } from "../contacts/Avatar";
import { useContactLabel } from "../contacts/useContactLabel";
import { AlertBanner, ListSkeleton, useDateLabel } from "../misc/redesign";
import { SectionCard } from "../misc/redesign/SectionCard";
import type { Activity, Contact, Deal, Sale } from "../types";

const SHOWN_ACTIVITY = 2;
const MORE_ACTIVITY = 10;
const AVATAR_SIZE = 32;

export const DashboardActivityLog = () => {
  const translate = useTranslate();
  const notify = useNotify();
  const cardRef = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(SHOWN_ACTIVITY);
  const {
    data: activities,
    total = 0,
    isPending,
    error,
    refetch,
  } = useGetList<Activity>(
    "activity_log",
    {
      pagination: { page: 1, perPage: shown },
      sort: { field: "date", order: "DESC" },
    },
    {
      placeholderData: keepPreviousData,
      onError: () => {
        if (activities || shown === SHOWN_ACTIVITY) return;
        setShown(shown - MORE_ACTIVITY);
        notify("crm.today.latest_activity.load_error", { type: "error" });
      },
    },
  );

  const retryKeepingFocus = () => {
    cardRef.current?.focus();
    void refetch();
  };

  return (
    <SectionCard
      ref={cardRef}
      tabIndex={-1}
      data-region="latest-activity"
      title={translate("crm.today.latest_activity.title")}
      action={
        total > shown && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="px-3.5"
            onClick={() => setShown(shown + MORE_ACTIVITY)}
          >
            {translate("crm.today.latest_activity.show_more")}
          </Button>
        )
      }
      className="outline-none"
    >
      {isPending && (
        <ListSkeleton
          rows={SHOWN_ACTIVITY}
          aria-label={translate("crm.today.latest_activity.loading")}
          className="border-0 p-0"
        />
      )}
      {error && (
        <AlertBanner
          tone="error"
          className="mt-3"
          action={
            <Button
              type="button"
              variant="secondary"
              onClick={retryKeepingFocus}
            >
              <RefreshCw aria-hidden />
              {translate("crm.common.retry")}
            </Button>
          }
        >
          {translate("crm.today.latest_activity.load_error")}
        </AlertBanner>
      )}
      {activities?.length === 0 && (
        <p className="pt-2.5 text-[15px] text-muted-foreground">
          {translate("crm.today.latest_activity.empty")}{" "}
          <Link
            to="/contacts/create"
            className="font-medium text-link no-underline hover:text-brand"
          >
            {translate("crm.today.latest_activity.add_contact")}
          </Link>
        </p>
      )}
      {activities && activities.length > 0 && (
        <ul>
          {activities.map((activity) => (
            <ActivityRow key={activity.id} activity={activity} />
          ))}
        </ul>
      )}
    </SectionCard>
  );
};

const ActivityRow = ({ activity }: { activity: Activity }) => {
  const dateLabel = useDateLabel();
  const { referenceRecord: actor } = useReference<Sale>({
    reference: "sales",
    id: activity.sales_id!,
    options: { enabled: activity.sales_id != null },
  });
  const actorName = actor ? `${actor.first_name} ${actor.last_name}` : "";
  const action = useActionLabel(activity);
  const note = activity.contactNote ?? activity.dealNote;
  return (
    <li className="flex gap-3 border-b py-3 last:border-b-0">
      <PersonAvatar
        aria-hidden
        name={actorName}
        src={actor?.avatar?.src}
        size={AVATAR_SIZE}
      />
      <div className="min-w-0 flex-1 wrap-anywhere">
        <span>
          <b className="font-medium">{actorName}</b>
          {` ${action}`}
        </span>
        <p className="mt-[3px] line-clamp-3 text-[14px] text-foreground-soft">
          {note?.text}
        </p>
      </div>
      <span className="text-[13px] whitespace-nowrap text-muted-foreground">
        {activity.date && dateLabel(activity.date)}
      </span>
    </li>
  );
};

const useActionLabel = (activity: Activity) => {
  const translate = useTranslate();
  const getContactLabel = useContactLabel();
  const contactId = activity.contactNote?.contact_id;
  const dealId = activity.dealNote?.deal_id;
  const { referenceRecord: notedContact } = useReference<Contact>({
    reference: "contacts",
    id: contactId,
    options: { enabled: contactId != null },
  });
  const { referenceRecord: notedDeal } = useReference<Deal>({
    reference: "deals",
    id: dealId,
    options: { enabled: dealId != null },
  });

  switch (activity.type) {
    case COMPANY_CREATED:
      return translate("crm.today.latest_activity.added_company", {
        name: activity.company.name,
      });
    case CONTACT_CREATED:
      return translate("crm.today.latest_activity.added_contact", {
        name: getContactLabel(activity.contact),
      });
    case CONTACT_NOTE_CREATED:
      return translate("crm.today.latest_activity.added_note", {
        name: notedContact ? getContactLabel(notedContact) : "",
      });
    case DEAL_CREATED:
      return translate("crm.today.latest_activity.added_deal", {
        name: activity.deal.name,
      });
    case DEAL_NOTE_CREATED:
      return translate("crm.today.latest_activity.added_deal_note", {
        name: notedDeal?.name ?? "",
      });
  }
};
