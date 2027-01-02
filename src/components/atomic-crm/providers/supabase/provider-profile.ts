import {
  HttpError,
  type DataProvider,
  type Identifier,
  type UpdateParams,
} from "ra-core";

import type { Task } from "../../types";
import { readRows, type LinkedCompany } from "./account-roster";
import { getSupabaseClient } from "./supabase";

export type YesNoOrUnknown = boolean | null;

export type EditableResearchField =
  "sales_profile" | "in_working_cohort" | "relationship_flags";

export type ResearchSource = {
  source: string | null;
  capturedAt: string | null;
  scores: Record<string, number>;
  salesProfile: string | null;
  relationshipFlags: Record<string, YesNoOrUnknown>;
  editedFields: EditableResearchField[];
};

type AccountName = Pick<LinkedCompany, "id" | "name">;

export type ProviderAccount = AccountName & {
  /** Null for a firm that bills for the provider's practice. */
  role: string | null;
};

export type ProviderProfile = {
  isPriority: YesNoOrUnknown;
  npis: string[];
  accounts: ProviderAccount[];
  research: ResearchSource[];
};

type ResearchRow = {
  source: string | null;
  captured_at: string | null;
  scores: Record<string, number | null> | null;
  sales_profile: string | null;
  in_working_cohort: YesNoOrUnknown;
  relationship_flags: Record<string, YesNoOrUnknown>;
  edited_fields: EditableResearchField[];
};

type MembershipRow = {
  role: string;
  companies: AccountName;
};

const NO_FLAGS: ResearchSource["relationshipFlags"] = { known: null };

const NO_RESEARCH: ResearchSource = {
  source: null,
  capturedAt: null,
  scores: {},
  salesProfile: null,
  relationshipFlags: NO_FLAGS,
  editedFields: [],
};

const toResearchSource = (row: ResearchRow): ResearchSource => ({
  source: row.source,
  capturedAt: row.captured_at,
  scores: Object.fromEntries(
    Object.entries(row.scores ?? {}).filter(
      (entry): entry is [string, number] => entry[1] !== null,
    ),
  ),
  salesProfile: row.sales_profile,
  relationshipFlags: { ...NO_FLAGS, ...row.relationship_flags },
  editedFields: row.edited_fields,
});

const getPriorityInAnySource = (rows: ResearchRow[]): YesNoOrUnknown => {
  const answers = rows.map(({ in_working_cohort }) => in_working_cohort);
  if (answers.includes(true)) return true;
  return answers.includes(false) ? false : null;
};

const fetchBillingFirms = async (
  practiceIds: Identifier[],
): Promise<ProviderAccount[]> => {
  if (practiceIds.length === 0) return [];
  const supabase = getSupabaseClient();
  const links = await readRows<{ rcm_company_id: Identifier }>(
    supabase
      .from("rcm_practice_links")
      .select("rcm_company_id")
      .in("practice_company_id", practiceIds),
  );
  if (links.length === 0) return [];
  const firms = await readRows<AccountName>(
    supabase
      .from("companies")
      .select("id, name")
      .in(
        "id",
        links.map(({ rcm_company_id }) => rcm_company_id),
      )
      .order("name"),
  );
  return firms.map(({ id, name }) => ({ id, name, role: null }));
};

const fetchAccounts = async (
  contactId: Identifier,
  primaryPracticeId: Identifier | null | undefined,
): Promise<ProviderAccount[]> => {
  const memberships = await readRows<MembershipRow>(
    getSupabaseClient()
      .from("contact_company_memberships")
      .select("role, companies!inner(id, name)")
      .eq("contact_id", contactId)
      .order("company_id"),
  );
  // A changed primary practice leaves the earlier membership in place.
  const practiceIds = memberships.map(({ companies }) => companies.id);
  const billingFirms = await fetchBillingFirms(
    primaryPracticeId == null
      ? practiceIds
      : [...practiceIds, primaryPracticeId],
  );
  return [
    ...memberships.map(({ role, companies: { id, name } }) => ({
      id,
      name,
      role,
    })),
    ...billingFirms,
  ];
};

export const fetchProviderProfile = async (
  contactId: Identifier,
  companyId: Identifier | null | undefined,
): Promise<ProviderProfile> => {
  const supabase = getSupabaseClient();
  const [research, identifiers, accounts] = await Promise.all([
    readRows<ResearchRow>(
      supabase
        .from("contact_research")
        .select(
          "source, captured_at, scores, sales_profile, in_working_cohort, relationship_flags, edited_fields",
        )
        .eq("contact_id", contactId)
        .order("source")
        .order("source_id"),
    ),
    readRows<{ value: string }>(
      supabase
        .from("contact_identifiers")
        .select("value")
        .eq("contact_id", contactId)
        .eq("type", "npi")
        .order("value"),
    ),
    fetchAccounts(contactId, companyId),
  ]);
  return {
    isPriority: getPriorityInAnySource(research),
    npis: identifiers.map(({ value }) => value),
    accounts,
    research: research.length ? research.map(toResearchSource) : [NO_RESEARCH],
  };
};

const CLOSED_TASK_MESSAGE_KEY = "crm.today.follow_ups.closed_error";

type TaskCommand =
  | { operation: "reschedule_task"; payload: { due_date: string | null } }
  | { operation: "complete_task"; payload?: undefined };

const runTaskCommand = async (
  taskId: Identifier,
  { operation, payload }: TaskCommand,
) => {
  const { error, status } = await getSupabaseClient().rpc(
    "execute_crm_command",
    {
      p_request_key: crypto.randomUUID(),
      p_operation: operation,
      p_payload: { task_id: Number(taskId), ...payload },
    },
  );
  if (!error) return;
  throw new HttpError(
    error.hint === "crm_followup_not_open"
      ? CLOSED_TASK_MESSAGE_KEY
      : error.message,
    status,
    error,
  );
};

export const isClosedTaskError = (error: unknown) =>
  error instanceof Error && error.message === CLOSED_TASK_MESSAGE_KEY;

const saveOpenTask = async (
  taskId: Identifier,
  changes: Partial<Task>,
): Promise<Task> => {
  const [saved] = await readRows<Task>(
    getSupabaseClient()
      .from("tasks")
      .update(changes)
      .eq("id", taskId)
      .is("done_date", null)
      .select("*"),
  );
  if (!saved) throw new HttpError(CLOSED_TASK_MESSAGE_KEY, 400);
  return saved;
};

export const updateTask = async (
  { data, previousData, ...params }: UpdateParams,
  updateRow: DataProvider["update"],
): Promise<any> => {
  const { due_date, done_date, ...fields } = data;
  const isRescheduled =
    due_date !== undefined && due_date !== previousData.due_date;
  const isCompleted = done_date != null && previousData.done_date == null;
  if (done_date === null && previousData.done_date != null) {
    throw new HttpError(CLOSED_TASK_MESSAGE_KEY, 400);
  }
  if (!isRescheduled && !isCompleted) {
    return updateRow("tasks", { ...params, data: fields, previousData });
  }

  const changes: Partial<Task> = {
    ...Object.fromEntries(
      Object.entries(fields).filter(
        ([field, value]) => value !== previousData[field],
      ),
    ),
    ...(isRescheduled && { due_date }),
    ...(isCompleted && { done_date }),
  };
  // Each command commits on its own, so a later failure would leave half the edit saved.
  if (Object.keys(changes).length > 1) {
    return { data: await saveOpenTask(params.id, changes) };
  }
  await runTaskCommand(
    params.id,
    isRescheduled
      ? { operation: "reschedule_task", payload: { due_date } }
      : { operation: "complete_task" },
  );
  return { data: { ...previousData, ...changes } };
};
