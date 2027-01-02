import { HttpError, type Identifier } from "ra-core";

import type { CrmFile, CrmFileAgreementState } from "../../types";
import { readRows } from "./account-roster";
import { getSupabaseClient } from "./supabase";

const FILE_COLUMNS =
  "id, google_file_id, name, mime_type, web_view_link, owner_account_id, company_id, deal_id, contact_id, agreement_state, agreement_set_by_sales_id, agreement_set_at, attached_by_sales_id, attached_at";

export const fetchCompanyFiles = (companyId: Identifier): Promise<CrmFile[]> =>
  readRows<CrmFile>(
    getSupabaseClient()
      .from("crm_files")
      .select(FILE_COLUMNS)
      .eq("company_id", companyId)
      .order("attached_at", { ascending: false })
      .order("id", { ascending: false }),
  );

export const removeCrmFile = async (fileId: Identifier): Promise<void> => {
  const { error, status } = await getSupabaseClient().rpc("remove_crm_file", {
    p_file_id: fileId,
  });
  if (error) throw new HttpError(error.message, status, error);
};

export const setCrmFileAgreement = async (
  fileId: Identifier,
  state: CrmFileAgreementState,
): Promise<void> => {
  const { error, status } = await getSupabaseClient().rpc(
    "set_crm_file_agreement",
    { p_file_id: fileId, p_state: state },
  );
  if (error) throw new HttpError(error.message, status, error);
};

const REMOVE_ERROR_KEYS = {
  crm_file_actor_forbidden: "forbidden",
  crm_file_not_found: "already_removed",
} as const;

const AGREEMENT_ERROR_KEYS = {
  crm_file_actor_forbidden: "forbidden",
  crm_file_not_found: "not_found",
} as const;

const getErrorHint = (error: unknown): unknown =>
  error instanceof HttpError ? error.body?.hint : undefined;

export const getRemoveFileErrorKey = (error: unknown) =>
  REMOVE_ERROR_KEYS[getErrorHint(error) as keyof typeof REMOVE_ERROR_KEYS] ??
  "failed";

export const getAgreementErrorKey = (error: unknown) =>
  AGREEMENT_ERROR_KEYS[
    getErrorHint(error) as keyof typeof AGREEMENT_ERROR_KEYS
  ] ?? "failed";
