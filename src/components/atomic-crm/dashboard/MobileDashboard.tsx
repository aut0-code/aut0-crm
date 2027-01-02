import { useGetList, useTimeout, useTranslate } from "ra-core";
import { Skeleton } from "@/components/ui/skeleton";

import type { Contact, ContactNote } from "../types";
import { DashboardActivityLog } from "./DashboardActivityLog";
import { DashboardStepper } from "./DashboardStepper";
import { DecisionBand } from "./DecisionBand";
import { ReplyReviewEntry } from "./ReplyReview";
import { TasksList } from "./TasksList";
import { useTodayLabel } from "./useTodayLabel";
import { Welcome } from "./Welcome";
import MobileHeader from "../layout/MobileHeader";
import { MobileContent } from "../layout/MobileContent";
import { useConfigurationContext } from "../root/ConfigurationContext";
import { config } from "../root/config";
import { defaultTitle } from "../root/defaultConfiguration";

const Wrapper = ({ children }: { children: React.ReactNode }) => {
  const { darkModeLogo, title } = useConfigurationContext();
  return (
    <>
      <MobileHeader>
        <div className="flex items-center gap-2">
          <img
            className="h-[26px] w-[66px] shrink-0 object-contain"
            src={darkModeLogo}
            alt={title}
          />
          <h1
            className={
              title === defaultTitle
                ? "sr-only"
                : "truncate text-xl font-semibold"
            }
          >
            {title}
          </h1>
        </div>
      </MobileHeader>
      <MobileContent>{children}</MobileContent>
    </>
  );
};

const LoadingCards = () => (
  <div>
    <Skeleton className="h-4 w-3/4 mb-4" />
    <Skeleton className="h-4 w-full mb-2" />
    <Skeleton className="h-4 w-full mb-2" />
    <Skeleton className="h-4 w-full mb-2" />
    <Skeleton className="h-4 w-full mb-2" />
  </div>
);

export const MobileDashboard = () => {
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
  const oneSecondHasPassed = useTimeout(1000);

  const isPending = isPendingContact || isPendingContactNotes;

  if (!isPending && totalContact === 0) {
    return (
      <Wrapper>
        <div className="flex flex-col gap-4">
          <ReplyReviewEntry />
          <DashboardStepper step={1} />
        </div>
      </Wrapper>
    );
  }

  if (!isPending && totalContact && totalContactNotes === 0) {
    return (
      <Wrapper>
        <div className="flex flex-col gap-4">
          <ReplyReviewEntry />
          <DashboardStepper step={2} contactId={dataContact?.[0]?.id} />
        </div>
      </Wrapper>
    );
  }

  return (
    <Wrapper>
      <div className="flex flex-col gap-4">
        <div className="leading-[1.45]">
          <h1 className="text-[27px] leading-[1.15] font-semibold tracking-[-0.02em]">
            {translate("crm.today.title")}
          </h1>
          <p className="mt-[3px] text-[15px] text-foreground-soft">
            {todayLabel}
          </p>
        </div>
        <DecisionBand variant="phone" />
        <ReplyReviewEntry />
        <TasksList variant="phone-today" />
        {isPending ? (
          oneSecondHasPassed && <LoadingCards />
        ) : (
          <>
            {config.isDemo ? <Welcome /> : null}
            <DashboardActivityLog />
          </>
        )}
      </div>
    </Wrapper>
  );
};
