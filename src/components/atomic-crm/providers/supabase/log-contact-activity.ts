import type { Identifier } from "ra-core";

import type {
  LogContactActivityParams,
  LogContactActivityResult,
} from "../../types";
import { mapContactActivityError } from "../commons/contactActivity";
import { getSupabaseClient } from "./supabase";

const toJsonNumber = (id: Identifier | null | undefined) =>
  id == null ? id : Number(id);

export const logContactActivity = async ({
  requestKey,
  activity,
  followUp,
}: LogContactActivityParams): Promise<LogContactActivityResult> => {
  const { data, error, status } = await getSupabaseClient().rpc(
    "log_contact_activity",
    {
      p_request_key: requestKey,
      p_activity: {
        ...activity,
        contact_id: toJsonNumber(activity.contact_id),
        deal_id: toJsonNumber(activity.deal_id),
      },
      p_follow_up: followUp
        ? { ...followUp, sales_id: toJsonNumber(followUp.sales_id) }
        : null,
    },
  );
  if (error) throw mapContactActivityError(error, status);
  return data[0];
};
