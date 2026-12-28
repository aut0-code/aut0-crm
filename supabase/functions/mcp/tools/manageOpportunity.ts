import type { McpServer } from "npm:@modelcontextprotocol/server@2.3.1";
import { z } from "npm:zod@^4.3.6";
import {
  findTextReasons,
  hasVisibleText,
  MAX_SUMMARY_LENGTH,
  type SalesSummaryRecord,
} from "../../_shared/salesPrivacy.ts";
import {
  CLOSE_EVIDENCE_INVALID,
  hintOf,
  KEY_CONFLICT,
  RefusedRequest,
  refusalOf,
} from "../crmCommands.ts";
import type { CrmTool } from "../registry.ts";
import type { RlsPostgres, SqlQuery } from "../rlsPostgres.ts";
import { logToolError, toolAnswer, toolError } from "../toolErrors.ts";
import { recordId } from "./findProspects.ts";
import {
  activitySchema,
  assertResolvedChannel,
  assertVisibleTargets,
  checkContent,
  forbidden,
} from "./logActivity.ts";
import { requestKey } from "./saveProspect.ts";

const SOURCE = "mcp";
const {
  channel,
  direction,
  occurred_at,
  summary,
  source_url,
  organization_id,
  matched_channel,
} = activitySchema.shape;

export interface Opportunity {
  deal_id: number;
  stage: string;
  event_id: number | null;
  replayed: boolean;
}

const providerId = recordId.describe("CRM id of the provider (contact)");

const interestSchema = z.strictObject({
  type: z.literal("log_interest"),
  provider_id: providerId,
  interest: z
    .enum(["expressed", "meeting_accepted"])
    .describe(
      "expressed when they asked about or agreed to discuss an agreement, meeting_accepted when they accepted a meeting",
    ),
  channel,
  direction,
  occurred_at,
  summary,
  source_url,
  organization_id,
  deal_id: recordId
    .optional()
    .describe(
      "CRM id of the open deal the interest is about. Needed only when the provider has several open deals",
    ),
  matched_channel,
});

const linkSchema = z.strictObject({
  type: z.literal("link_participant"),
  deal_id: recordId.describe("CRM id of the deal that stands for the group"),
  provider_id: providerId,
  from_deal_id: recordId
    .optional()
    .describe(
      "CRM id of the provider's own open deal. It is merged into deal_id when nobody else is on it",
    ),
});

const splitSchema = z.strictObject({
  type: z.literal("split_participant"),
  deal_id: recordId.describe("CRM id of the group deal they leave"),
  provider_id: providerId,
});

const moveSchema = z.strictObject({
  type: z.literal("move_stage"),
  deal_id: recordId.describe("CRM id of the deal"),
  expected_stage: z
    .string()
    .describe("Stage of the deal when you last read it"),
  stage: z
    .enum(["initial", "in-discussion", "won", "lost"])
    .describe("Stage to move the deal to"),
  signed_on: z.iso
    .date()
    .optional()
    .describe("Date of the signature, such as 2026-01-02. Required for won"),
  signature_evidence: z
    .string()
    .optional()
    .describe(
      `What shows that the agreement is signed, at most ${MAX_SUMMARY_LENGTH} characters. Required for won`,
    ),
  lost_reason: z
    .string()
    .optional()
    .describe(
      `Why the deal is lost, at most ${MAX_SUMMARY_LENGTH} characters. Required for lost`,
    ),
});

const opportunitySchema = z.strictObject({
  request_key: requestKey.describe(
    "Unique key you choose for this operation. Send the same key and the same input to retry it safely",
  ),
  operation: z.discriminatedUnion("type", [
    interestSchema,
    linkSchema,
    splitSchema,
    moveSchema,
  ]),
});

type Operation = z.infer<typeof opportunitySchema>["operation"];
type InterestInput = z.infer<typeof interestSchema>;
type LinkInput = z.infer<typeof linkSchema>;
type SplitInput = z.infer<typeof splitSchema>;
type MoveInput = z.infer<typeof moveSchema>;

interface Written {
  id: number;
  replayed: boolean;
}

interface WrittenDeal {
  deal_id: number;
  replayed: boolean;
}

export async function writeOnce(
  query: SqlQuery,
  request: { operation: string; key: string; payload: object },
  entityType: "crm_activity_events" | "deals" | "crm_outreach_draft_revisions",
  write: () => Promise<Written>,
): Promise<Written> {
  const params = [
    request.operation,
    request.key,
    JSON.stringify(request.payload),
  ];
  const [claim] = (await query(
    `select replayed, result_entity_id
     from crm_private.claim_request_key($1, $2, crm_private.request_payload_hash($3::jsonb))`,
    params,
  )) as { replayed: boolean; result_entity_id: number }[];
  if (claim.replayed) return { id: claim.result_entity_id, replayed: true };

  const written = await write();
  await query(
    `select crm_private.complete_request_key(
       $1, $2, crm_private.request_payload_hash($3::jsonb), $4, $5,
       coalesce(nullif(current_setting('crm.audit_correlation_id', true), '')::uuid, gen_random_uuid())
     )`,
    [...params, entityType, written.id],
  );
  return written;
}

async function explaining<Result>(
  hint: string,
  message: string,
  work: Promise<Result>,
): Promise<Result> {
  try {
    return await work;
  } catch (error) {
    if (hintOf(error) === hint) throw new RefusedRequest(message);
    throw error;
  }
}

async function assertOpenParticipant(
  query: SqlQuery,
  { deal_id, provider_id }: InterestInput,
) {
  if (deal_id === undefined) return;
  const [deal] = (await query(
    `select coalesce(contact_ids @> array[$2::bigint], false) as has_provider,
       archived_at is null and stage not in ('won', 'lost') as is_open
     from public.deals where id = $1 for share`,
    [deal_id, provider_id],
  )) as { has_provider: boolean; is_open: boolean }[];
  if (deal && !deal.is_open) {
    throw new RefusedRequest(
      `Deal ${deal_id} is closed or archived, so it takes no new interest. Leave out deal_id to join the provider's open deal, or to open a new one in stage initial when they have none.`,
    );
  }
  if (!deal?.has_provider) {
    throw new RefusedRequest(
      `Provider ${provider_id} is not on deal ${deal_id}. If they share that agreement, add them with link_participant first. Otherwise leave out deal_id.`,
    );
  }
}

async function recordInterest(
  query: SqlQuery,
  input: InterestInput,
  event: object,
): Promise<Written> {
  await assertVisibleTargets(query, input);
  await assertResolvedChannel(query, input);
  await assertOpenParticipant(query, input);
  const [logged] = await explaining(
    "crm_activity_invalid",
    "The CRM does not accept this as interest. Log your own outbound text, note or email with log_activity instead. Otherwise reword the summary as short sales facts, or leave out source_url.",
    query(
      "select event_id, deal_id, replayed from public.log_crm_interest($1::jsonb)",
      [JSON.stringify(event)],
    ) as Promise<
      { event_id: number; deal_id: number | null; replayed: boolean }[]
    >,
  );
  if (logged.replayed) throw new RefusedRequest(KEY_CONFLICT);
  if (logged.deal_id === null) {
    throw new RefusedRequest(
      "The provider has several open deals. Ask the user which one this is about and pass its deal_id: read_timeline shows the deals of a provider.",
    );
  }
  return { id: logged.event_id, replayed: false };
}

const interestEventId = (userId: string, key: string) =>
  `interest:${userId}:${key}`;

async function logInterest(
  query: SqlQuery,
  key: string,
  input: InterestInput,
  content: SalesSummaryRecord,
  userId: string,
) {
  const facts = {
    channel: input.channel,
    direction: content.direction,
    occurred_at: content.occurred_at,
    contact_id: input.provider_id,
    company_id: input.organization_id,
    deal_id: input.deal_id,
    interest: input.interest,
  };
  const event = {
    ...facts,
    source: SOURCE,
    source_event_id: interestEventId(userId, key),
    summary: content.summary,
    source_url: input.source_url === undefined ? null : content.source_url,
  };
  const { id, replayed } = await writeOnce(
    query,
    { operation: "log_interest", key, payload: facts },
    "crm_activity_events",
    () => recordInterest(query, input, event),
  );
  const [stored] = (await query(
    "select deal_id from public.crm_activity_events where id = $1",
    [id],
  )) as { deal_id: number | null }[];
  return { deal_id: stored?.deal_id ?? null, event_id: id, replayed };
}

async function linkParticipant(
  query: SqlQuery,
  key: string,
  { deal_id, provider_id, from_deal_id }: LinkInput,
) {
  const [linked] = (await query(
    "select deal_id, replayed from public.link_deal_participant($1, $2, $3, $4)",
    [key, deal_id, provider_id, from_deal_id ?? null],
  )) as WrittenDeal[];
  return { ...linked, event_id: null };
}

async function splitParticipant(
  query: SqlQuery,
  key: string,
  { deal_id, provider_id }: SplitInput,
) {
  const [split] = (await query(
    "select deal_id, replayed from public.split_deal_participant($1, $2, $3)",
    [key, deal_id, provider_id],
  )) as WrittenDeal[];
  return { ...split, event_id: null };
}

async function writeMove(
  query: SqlQuery,
  input: Omit<MoveInput, "type">,
): Promise<Written> {
  const [deal] = (await query(
    "select stage from public.deals where id = $1 for update",
    [input.deal_id],
  )) as { stage: string }[];
  const [moved] = await explaining(
    "crm_deal_stage_conflict",
    `The deal changed after you read it: deal ${input.deal_id} is now in stage ${deal?.stage}. Check with the user that the move still applies, then send it with that expected_stage and a new request_key.`,
    query(
      "select deal_id, replayed from public.move_deal_stage($1, $2, $3, $4::date, $5, $6)",
      [
        input.deal_id,
        input.expected_stage,
        input.stage,
        input.signed_on ?? null,
        input.signature_evidence ?? null,
        input.lost_reason ?? null,
      ],
    ) as Promise<WrittenDeal[]>,
  );
  return { id: moved.deal_id, replayed: moved.replayed };
}

async function moveStage(
  query: SqlQuery,
  key: string,
  { type: operation, ...payload }: MoveInput,
) {
  const { id, replayed } = await writeOnce(
    query,
    { operation, key, payload },
    "deals",
    () => writeMove(query, payload),
  );
  return { deal_id: id, event_id: null, replayed };
}

type Command = (
  query: SqlQuery,
) => Promise<
  Omit<Opportunity, "deal_id" | "stage"> & { deal_id: number | null }
>;

function commandOf(input: Operation, key: string, userId: string): Command {
  switch (input.type) {
    case "log_interest": {
      const content = checkContent(input);
      if (!hasVisibleText(content.summary)) {
        throw new RefusedRequest("summary must have visible text.");
      }
      return (query) => logInterest(query, key, input, content, userId);
    }
    case "link_participant":
      return (query) => linkParticipant(query, key, input);
    case "split_participant":
      return (query) => splitParticipant(query, key, input);
    case "move_stage": {
      const texts = [input.signature_evidence, input.lost_reason].filter(
        (text) => text !== undefined,
      );
      const reasons = texts.flatMap((text) => findTextReasons(text));
      if (reasons.length > 0) throw forbidden(reasons);
      if (!texts.every(hasVisibleText)) {
        throw new RefusedRequest(CLOSE_EVIDENCE_INVALID);
      }
      return (query) => moveStage(query, key, input);
    }
  }
}

async function run(query: SqlQuery, command: Command): Promise<Opportunity> {
  const { deal_id, event_id, replayed } = await command(query);
  const [deal] = (await query("select stage from public.deals where id = $1", [
    deal_id,
  ])) as { stage: string }[];
  if (deal_id === null || !deal) {
    throw new RefusedRequest(
      "This request_key was already used, but its deal was deleted or you cannot access it.",
    );
  }
  return { deal_id, stage: deal.stage, event_id, replayed };
}

export const manageOpportunity: CrmTool<
  McpServer,
  { postgres: RlsPostgres; userId: string }
> = {
  name: "manage_opportunity",
  action: "edit",
  register(server, { postgres, userId }) {
    server.registerTool(
      "manage_opportunity",
      {
        title: "Manage Opportunity",
        description: `Log interest in an agreement, choose who shares a deal, or move a deal through its stages. One deal stands for one potential agreement. Each call runs one operation and saves everything or nothing.

- log_interest records a call, text, note, email or meeting in which a provider showed interest. It joins their open deal, or opens one in stage initial. This is the only way to open a deal for a new provider: never log interest that they did not show. Use log_activity for any other contact.
- link_participant adds a provider to a deal when both decide together. A second doctor's interest opens their own deal, so pass that deal as from_deal_id to merge it.
- split_participant gives a provider who decides alone their own deal in stage initial.
- move_stage moves initial to in-discussion when talks about the agreement start, then in-discussion to won with signed_on and signature_evidence. Any open deal can move to lost with lost_reason. won and lost are final: ask the user first.

Returns the deal_id, its current stage, and the event_id of logged interest or null. When replayed is true, nothing was written, because the CRM already had this change; stage is still the current one.

Never include patient or dispute details, raw mail, quoted threads or attachments.`,
        inputSchema: opportunitySchema,
        annotations: { destructiveHint: true, idempotentHint: true },
      },
      async ({ request_key, operation }) => {
        // eslint-disable-next-line no-console
        console.log(
          `[MCP manage_opportunity] user=${userId} operation=${operation.type}`,
        );
        try {
          const command = commandOf(operation, request_key, userId);
          return toolAnswer(
            await postgres.transaction((query) => run(query, command)),
          );
        } catch (error) {
          const refusal = refusalOf(error);
          if (refusal) {
            return toolError(`Error: nothing was written. ${refusal}`);
          }
          logToolError("manage_opportunity", userId, error);
          return toolError(
            "Error: could not update the opportunity. Try again with the same request_key: a write that already went through is not repeated.",
          );
        }
      },
    );
  },
};
