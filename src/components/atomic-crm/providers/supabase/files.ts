import { HttpError, type Identifier } from "ra-core";

import type { CrmCompanyDriveFolder, CrmFile } from "../../types";
import { readRows } from "./account-roster";
import { getSupabaseClient } from "./supabase";
import { invokeFunction } from "./workspace-access";

const FILE_COLUMNS =
  "id, google_file_id, name, mime_type, web_view_link, owner_account_id, company_id, deal_id, contact_id, agreement_state, agreement_set_by_sales_id, agreement_set_at, attached_by_sales_id, attached_at";
const FOLDER_COLUMNS =
  "id, company_id, google_file_id, owner_account_id, status, web_view_link, created_by_sales_id, created_at";

export const fetchCompanyFiles = (companyId: Identifier): Promise<CrmFile[]> =>
  readRows<CrmFile>(
    getSupabaseClient()
      .from("crm_files")
      .select(FILE_COLUMNS)
      .eq("company_id", companyId)
      .order("attached_at", { ascending: false })
      .order("id", { ascending: false }),
  );

export const fetchCompanyDriveFolder = async (
  companyId: Identifier,
): Promise<CrmCompanyDriveFolder | null> => {
  const folders = await readRows<CrmCompanyDriveFolder>(
    getSupabaseClient()
      .from("crm_company_drive_folders")
      .select(FOLDER_COLUMNS)
      .eq("company_id", companyId)
      .limit(1),
  );
  return folders[0] ?? null;
};

const runDriveCommand = (command: Record<string, unknown>) =>
  invokeFunction("google-drive", { body: command });

/** The token opens Google's file picker. Never store it. */
export const fetchPickerToken = async (
  accountEmail: string,
): Promise<string> => {
  const reply = (await runDriveCommand({
    action: "picker_token",
    account_email: accountEmail,
  })) as { data?: { accessToken?: unknown } } | null;
  const accessToken = reply?.data?.accessToken;
  if (typeof accessToken !== "string") {
    throw new Error("The Google file picker could not be opened");
  }
  return accessToken;
};

export const attachDriveFile = async ({
  accountEmail,
  fileId,
  companyId,
  dealId,
}: {
  accountEmail: string;
  fileId: string;
  companyId: Identifier;
  dealId?: Identifier;
}): Promise<void> => {
  await runDriveCommand({
    action: "attach",
    account_email: accountEmail,
    file_id: fileId,
    company_id: Number(companyId),
    ...(dealId != null && { deal_id: Number(dealId) }),
  });
};

export const createCompanyFolder = async (
  accountEmail: string,
  companyId: Identifier,
): Promise<void> => {
  await runDriveCommand({
    action: "create_folder",
    account_email: accountEmail,
    company_id: Number(companyId),
  });
};

export const removeCrmFile = async (fileId: Identifier): Promise<void> => {
  const { error, status } = await getSupabaseClient().rpc("remove_crm_file", {
    p_file_id: fileId,
  });
  if (error) throw new HttpError(error.message, status, error);
};

const REMOVE_ERROR_KEYS = {
  crm_file_actor_forbidden: "forbidden",
  crm_file_not_found: "already_removed",
} as const;

export const getRemoveFileErrorKey = (error: unknown) => {
  const hint: unknown =
    error instanceof HttpError ? error.body?.hint : undefined;
  return REMOVE_ERROR_KEYS[hint as keyof typeof REMOVE_ERROR_KEYS] ?? "failed";
};
