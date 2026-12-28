import type { SqlQuery } from "./rlsPostgres.ts";

export class RefusedRequest extends Error {}

export const KEY_CONFLICT =
  "This request_key was already used with other input. Repeat the original input to retry it, or use a new request_key.";

export const TASK_NOT_OPEN =
  "The task was not found, is already done, or you cannot access it. Check it with list_tasks.";

const REFUSALS_BY_HINT: Record<string, string> = {
  crm_request_key_conflict: KEY_CONFLICT,
  crm_activity_conflict: KEY_CONFLICT,
  crm_activity_invalid:
    "The CRM does not accept this summary or source_url. Reword the summary as short sales facts, or leave out source_url.",
  crm_followup_not_open: TASK_NOT_OPEN,
};

export function refusalOf(error: unknown): string | undefined {
  if (error instanceof RefusedRequest) return error.message;
  const hint = (error as { hint?: unknown } | null)?.hint;
  return typeof hint === "string" ? REFUSALS_BY_HINT[hint] : undefined;
}

export interface TaskResult {
  task_id: number;
  replayed: boolean;
}

export async function runTaskCommand(
  query: SqlQuery,
  requestKey: string,
  operation: "create_task" | "complete_task",
  payload: object,
): Promise<TaskResult> {
  const [result] = (await query(
    `select result_entity_id as task_id, replayed
     from public.execute_crm_command($1, $2, $3::jsonb)`,
    [requestKey, operation, JSON.stringify(payload)],
  )) as TaskResult[];
  return result;
}
