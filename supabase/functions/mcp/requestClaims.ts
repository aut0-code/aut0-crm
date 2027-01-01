import { hintOf } from "./crmCommands.ts";
import type { SqlQuery } from "./rlsPostgres.ts";

export interface KeyedRequest {
  operation: string;
  key: string;
  payload: object;
  // What an earlier release hashed for the same input.
  legacyPayload?: object;
}

export interface RequestClaim {
  replayed: boolean;
  result_entity_id: number;
}

const FINER_THAN_MICROSECONDS = /(\.\d{6})\d+/;

export const isFinerThanMicroseconds = (time: string) =>
  FINER_THAN_MICROSECONDS.test(time);

export const toMicroseconds = (time: string) =>
  time.replace(FINER_THAN_MICROSECONDS, "$1");

/**
 * Keys saved before microseconds were kept hashed the time cut to milliseconds. time_precision keeps
 * the two kinds apart, so a new key saved at .000Z still refuses a retry at .000900Z.
 */
export function timedPayloads(
  facts: { occurred_at: string },
  requestedTime: string,
): Pick<KeyedRequest, "payload" | "legacyPayload"> {
  const legacyPayload = {
    ...facts,
    occurred_at: facts.occurred_at.replace(/(\.\d{3})\d+/, "$1"),
  };
  // Only an earlier release accepted such a time, so no new key can match it.
  if (isFinerThanMicroseconds(requestedTime)) return { payload: legacyPayload };
  return {
    payload: { ...facts, time_precision: "microsecond" },
    legacyPayload,
  };
}

async function claim(
  query: SqlQuery,
  { operation, key }: KeyedRequest,
  payload: object,
): Promise<RequestClaim> {
  const [claimed] = (await query(
    `select replayed, result_entity_id
     from crm_private.claim_request_key($1, $2, crm_private.request_payload_hash($3::jsonb))`,
    [operation, key, JSON.stringify(payload)],
  )) as RequestClaim[];
  return claimed;
}

export async function claimRequest(
  query: SqlQuery,
  request: KeyedRequest,
): Promise<RequestClaim> {
  const { payload, legacyPayload } = request;
  if (!legacyPayload) return claim(query, request, payload);

  await query("savepoint request_claim");
  try {
    return await claim(query, request, payload);
  } catch (error) {
    if (hintOf(error) !== "crm_request_key_conflict") throw error;
    await query("rollback to savepoint request_claim");
    return claim(query, request, legacyPayload);
  }
}
