import { Trash2 } from "lucide-react";
import { EditBase, useNotify, useRedirect, useTranslate } from "ra-core";
import { DeleteButton } from "@/components/admin/delete-button";
import { Dialog } from "@/components/ui/dialog";

import { ListSkeleton } from "../misc/redesign";
import { getDealSaveErrorKey } from "../providers/supabase/deal-pipeline";
import { DealForm, DealFormContent } from "./DealDialog";
import { DealInputs } from "./DealInputs";

export const DealEdit = ({ open, id }: { open: boolean; id?: string }) => {
  const translate = useTranslate();
  const redirect = useRedirect();
  const notify = useNotify();

  const showDeal = () => {
    redirect(`/deals/${id}/show`, undefined, undefined, undefined, {
      _scrollToTop: false,
    });
  };

  return (
    <Dialog open={open} onOpenChange={showDeal}>
      <DealFormContent>
        {id ? (
          <EditBase
            id={id}
            loading={
              <ListSkeleton aria-label={translate("crm.deals.sheet.loading")} />
            }
            mutationMode="pessimistic"
            mutationOptions={{
              onSuccess: () => {
                notify("resources.deals.updated", {});
                showDeal();
              },
              onError: (error) =>
                notify(getDealSaveErrorKey(error), { type: "error" }),
            }}
          >
            <DealForm
              title={translate("crm.deals.form.edit_title")}
              start={
                <DeleteButton
                  icon={<Trash2 />}
                  variant="destructive"
                  size="lg"
                  className=""
                />
              }
            >
              <DealInputs />
            </DealForm>
          </EditBase>
        ) : null}
      </DealFormContent>
    </Dialog>
  );
};
