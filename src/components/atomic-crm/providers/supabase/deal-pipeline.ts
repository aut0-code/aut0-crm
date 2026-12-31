import { HttpError, type Identifier } from "ra-core";

import type { Deal } from "../../types";
import { getSupabaseClient } from "./supabase";

const LINK_ERROR_KEYS: Record<string, string> = {
  crm_deal_move_required: "move_required",
  crm_deal_not_open: "not_open",
  crm_deal_date_conflict: "date_conflict",
  crm_deal_participant_not_found: "already_moved",
};

/**
 * The contact's only other open deal for the practice. Null when there is none,
 * or several: the server then refuses rather than guess which one to merge.
 */
const findOnlyOpenDealId = async (
  deal: Deal,
  contactId: Identifier,
): Promise<Identifier | null> => {
  const { data, error, status } = await getSupabaseClient()
    .from("deals")
    .select("id")
    .contains("contact_ids", [contactId])
    .neq("id", deal.id)
    .or(`company_id.eq.${deal.company_id},company_id.is.null`)
    .is("archived_at", null)
    .not("stage", "in", "(won,lost)")
    .limit(2);
  if (error) throw new HttpError(error.message, status, error);
  return data.length === 1 ? data[0].id : null;
};

export const linkDealParticipant = async (
  deal: Deal,
  contactId: Identifier,
): Promise<void> => {
  const fromDealId = await findOnlyOpenDealId(deal, contactId);
  const { error, status } = await getSupabaseClient().rpc(
    "link_deal_participant",
    {
      p_request_key: crypto.randomUUID(),
      p_deal_id: deal.id,
      p_contact_id: contactId,
      p_from_deal_id: fromDealId,
    },
  );
  if (error) throw new HttpError(error.message, status, error);
};

const getHint = (error: unknown) =>
  error instanceof HttpError ? error.body?.hint : undefined;

export const getDealLinkErrorKey = (error: unknown): string =>
  `resources.deals.participants.errors.${LINK_ERROR_KEYS[getHint(error)] ?? "unknown"}`;

const STAGE_ERROR_KEYS: Record<string, string> = {
  crm_deal_close_evidence: "close_evidence",
  crm_deal_stage_conflict: "stage_conflict",
  crm_deal_closed: "closed",
  crm_deal_stage_transition: "stage_transition",
  crm_deal_not_found: "not_found",
};

export const getDealSaveErrorKey = (error: unknown): string => {
  if (getHint(error) === "crm_deal_estimate_invalid") {
    return "resources.deals.validation.estimate_refused";
  }
  return error instanceof Error && error.message
    ? error.message
    : "ra.notification.http_error";
};

export type DealStageMove = Pick<
  Deal,
  "stage" | "signed_on" | "signature_evidence" | "lost_reason"
>;

export const moveDealStage = async (
  deal: Deal,
  move: DealStageMove,
): Promise<void> => {
  const { error, status } = await getSupabaseClient().rpc("move_deal_stage", {
    p_deal_id: deal.id,
    p_expected_stage: deal.stage,
    p_stage: move.stage,
    p_signed_on: move.signed_on,
    p_signature_evidence: move.signature_evidence,
    p_lost_reason: move.lost_reason,
  });
  if (error) throw new HttpError(error.message, status, error);
};

export const getDealStageErrorKey = (error: unknown): string =>
  `resources.deals.stage_actions.errors.${STAGE_ERROR_KEYS[getHint(error)] ?? "unknown"}`;

export const getAdoptionDateErrorKey = (error: unknown): string =>
  `crm.deals.sheet.progress.${getHint(error) === "crm_deal_date_invalid" ? "date_invalid" : "date_error"}`;
