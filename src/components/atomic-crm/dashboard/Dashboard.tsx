import { useGetList, useTranslate } from "ra-core";

import { PageTitle } from "../misc/redesign/PageTitle";
import { config } from "../root/config";
import type { Contact, ContactNote } from "../types";
import { DashboardActivityLog } from "./DashboardActivityLog";
import { DashboardStepper } from "./DashboardStepper";
import { DealsChart } from "./DealsChart";
import { DecisionBand } from "./DecisionBand";
import { HotContacts } from "./HotContacts";
import { InterestedReplies } from "./InterestedReplies";
import { RecentlyOpened } from "./RecentlyOpened";
import { TasksList } from "./TasksList";
import { useTodayLabel } from "./useTodayLabel";
import { Welcome } from "./Welcome";

export const Dashboard = () => (
  <>
    <RecentlyOpened />
    <DashboardContent />
  </>
);

const DashboardContent = () => {
  const translate = useTranslate();
  const todayLabel = useTodayLabel();
  const {
    data: dataContact,
    total: totalContact,
    isPending: isPendingContact,
  } = useGetList<Contact>("contacts", {
    pagination: { page: 1, perPage: 1 },
  });

  const { total: totalContactNotes, isPending: isPendingContactNotes } =
    useGetList<ContactNote>("contact_notes", {
      pagination: { page: 1, perPage: 1 },
    });

  const { total: totalDeal, isPending: isPendingDeal } = useGetList<Contact>(
    "deals",
    {
      pagination: { page: 1, perPage: 1 },
    },
  );

  const isPending = isPendingContact || isPendingContactNotes || isPendingDeal;

  const setupTitle = (
    <h1 className="sr-only">{translate("crm.layout.nav.today")}</h1>
  );

  if (!isPending && totalContact === 0) {
    return (
      <>
        {setupTitle}
        <DashboardStepper step={1} />
      </>
    );
  }

  if (!isPending && totalContact && totalContactNotes === 0) {
    return (
      <>
        {setupTitle}
        <DashboardStepper step={2} contactId={dataContact?.[0]?.id} />
      </>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <PageTitle
        data-region="title"
        title={translate("crm.today.title")}
        subtitle={todayLabel}
      />
      <DecisionBand variant="desktop" />
      {isPending ? null : (
        <div className="flex flex-wrap items-start gap-6">
          <div className="flex min-w-0 flex-[3_1_500px] flex-col gap-6">
            <TasksList />
            <DashboardActivityLog />
          </div>
          <div className="flex min-w-0 flex-[2_1_320px] flex-col gap-6">
            <InterestedReplies />
            {config.isDemo ? <Welcome /> : null}
            {totalDeal ? <DealsChart /> : null}
            <HotContacts />
          </div>
        </div>
      )}
    </div>
  );
};
