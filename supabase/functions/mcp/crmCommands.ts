import { MAX_SUMMARY_LENGTH } from "../_shared/salesPrivacy.ts";
import type { SqlQuery } from "./rlsPostgres.ts";

export class RefusedRequest extends Error {}

export const KEY_CONFLICT =
  "This request_key was already used with other input. Repeat the original input to retry it, or use a new request_key.";

export const TASK_NOT_OPEN =
  "The task was not found, is already done, or you cannot access it. Check it with list_tasks.";

export const CLOSE_EVIDENCE_INVALID = `The evidence does not fit the stage. won needs signed_on, not in the future, and signature_evidence. lost needs lost_reason only. Open stages take none of them. Each text must be short, visible sales facts, at most ${MAX_SUMMARY_LENGTH} characters.`;

const REFUSALS_BY_HINT: Record<string, string> = {
  crm_request_key_conflict: KEY_CONFLICT,
  crm_activity_conflict: KEY_CONFLICT,
  crm_activity_invalid:
    "The CRM does not accept this summary or source_url. Reword the summary as short sales facts, or leave out source_url.",
  crm_activity_outcome_invalid:
    "The outcome does not fit the channel. A call takes spoke, left_message, no_answer or wrong_number. A meeting takes went_well, no_decision or did_not_show. Leave it out for other channels.",
  crm_followup_not_open: TASK_NOT_OPEN,
  crm_contact_not_found: "The provider was not found, or you cannot access it.",
  crm_deal_not_found: "The deal was not found, or you cannot access it.",
  crm_deal_participant_not_found:
    "The provider is not on the deal they would leave. Find their deal with read_timeline.",
  crm_deal_move_required:
    "The provider has another open deal for this practice. Pass it as from_deal_id to move them, once the user confirms that it is the same agreement.",
  crm_deal_not_open:
    "A deal is closed or archived, so its participants cannot change.",
  crm_deal_split_needs_others:
    "The provider is the only participant of this deal, so it is already independent.",
  crm_deal_date_conflict:
    "The two deals record different onboarding or first-use dates. Ask the user to correct them in the CRM first.",
  crm_deal_closed: "The deal is closed: its stage and evidence are final.",
  crm_deal_stage_transition:
    "A deal moves from initial to in-discussion, then to won. Any open deal can move to lost.",
  crm_deal_close_evidence: CLOSE_EVIDENCE_INVALID,
  crm_draft_invalid:
    "The CRM does not accept this draft. Check each address, and remove patient or dispute details, quoted mail and attachments.",
  crm_draft_not_found: "The draft was not found, or you cannot access it.",
  crm_draft_stale_revision:
    "The draft has a newer revision. Read it with read_outreach_draft, then revise its current_revision_id with a new request_key.",
  crm_draft_unchanged:
    "The draft already has exactly this content, so no new revision is needed.",
};

export function hintOf(error: unknown): string | undefined {
  const hint = (error as { hint?: unknown } | null)?.hint;
  return typeof hint === "string" ? hint : undefined;
}

export function refusalOf(error: unknown): string | undefined {
  if (error instanceof RefusedRequest) return error.message;
  return REFUSALS_BY_HINT[hintOf(error) ?? ""];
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
