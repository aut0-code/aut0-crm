import { useQueryClient } from "@tanstack/react-query";
import {
  CreateBase,
  useDataProvider,
  useGetIdentity,
  useListContext,
  useNotify,
  useRedirect,
  useTranslate,
  type GetListResult,
} from "ra-core";
import { useLocation } from "react-router";
import { Dialog } from "@/components/ui/dialog";

import { getDealSaveErrorKey } from "../providers/supabase/deal-pipeline";
import type { Deal } from "../types";
import { DealForm, DealFormContent } from "./DealDialog";
import { DealInputs } from "./DealInputs";
import { NEW_DEAL_TERMS } from "./dealUtils";

export const DealCreate = ({ open }: { open: boolean }) => {
  const translate = useTranslate();
  const redirect = useRedirect();
  const dataProvider = useDataProvider();
  const notify = useNotify();
  const { data: allDeals } = useListContext<Deal>();

  const handleClose = () => {
    redirect("/deals");
  };

  const queryClient = useQueryClient();

  const onSuccess = async (deal: Deal) => {
    if (!allDeals) {
      redirect("/deals");
      return;
    }
    // increase the index of all deals in the same stage as the new deal
    // first, get the list of deals in the same stage
    const deals = allDeals.filter(
      (d: Deal) => d.stage === deal.stage && d.id !== deal.id,
    );
    // update the actual deals in the database
    await Promise.all(
      deals.map(async (oldDeal) =>
        dataProvider.update("deals", {
          id: oldDeal.id,
          data: { index: oldDeal.index + 1 },
          previousData: oldDeal,
        }),
      ),
    );
    // refresh the list of deals in the cache as we used dataProvider.update(),
    // which does not update the cache
    const dealsById = deals.reduce(
      (acc, d) => ({
        ...acc,
        [d.id]: { ...d, index: d.index + 1 },
      }),
      {} as { [key: string]: Deal },
    );
    const now = Date.now();
    queryClient.setQueriesData<GetListResult | undefined>(
      { queryKey: ["deals", "getList"] },
      (res) => {
        if (!res) return res;
        return {
          ...res,
          data: res.data.map((d: Deal) => dealsById[d.id] || d),
        };
      },
      { updatedAt: now },
    );
    redirect("/deals");
  };

  const onError = (error: unknown) =>
    notify(getDealSaveErrorKey(error), { type: "error" });

  const { identity } = useGetIdentity();
  // ra-core applies `state.record` to every form on the page, including the
  // contact sheet opened from this one, so the company has its own key.
  const { state } = useLocation();

  return (
    <Dialog open={open} onOpenChange={() => handleClose()}>
      <DealFormContent data-region="new-deal">
        <CreateBase resource="deals" mutationOptions={{ onSuccess, onError }}>
          <DealForm
            title={translate("crm.deals.form.new_title")}
            defaultValues={{
              sales_id: identity?.id,
              company_id: state?.company_id,
              contact_ids: [],
              index: 0,
              ...NEW_DEAL_TERMS,
            }}
          >
            <DealInputs />
          </DealForm>
        </CreateBase>
      </DealFormContent>
    </Dialog>
  );
};
