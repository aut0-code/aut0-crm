import { useTranslate } from "ra-core";

import { TasksList } from "../dashboard/TasksList";
import { MobileContent } from "../layout/MobileContent";
import MobileHeader from "../layout/MobileHeader";

export const MobileTasksList = () => {
  const translate = useTranslate();
  return (
    <>
      <MobileHeader>
        <h1 className="text-[21px] font-semibold tracking-[-0.01em]">
          {translate("crm.today.follow_ups.title")}
        </h1>
      </MobileHeader>
      <MobileContent>
        <TasksList variant="phone-page" />
      </MobileContent>
    </>
  );
};
