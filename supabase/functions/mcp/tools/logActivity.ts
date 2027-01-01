import type { McpServer } from "npm:@modelcontextprotocol/server@2.3.1";
import { z } from "npm:zod@^4.3.6";
import {
  findTextReasons,
  MAX_SUMMARY_LENGTH,
  validateSalesSummary,
  type FieldError,
  type ReasonCode,
  type SalesSummaryRecord,
} from "../../_shared/salesPrivacy.ts";
import {
  KEY_CONFLICT,
  RefusedRequest,
  refusalOf,
  runTaskCommand,
} from "../crmCommands.ts";
import type { CrmTool } from "../registry.ts";
import {
  claimRequest,
  isFinerThanMicroseconds,
  timedPayloads,
  toMicroseconds,
} from "../requestClaims.ts";
import type { RlsPostgres, SqlQuery } from "../rlsPostgres.ts";
import { logToolError, toolAnswer, toolError } from "../toolErrors.ts";
import { recordId } from "./findProspects.ts";
import { channelSchema, requestKey } from "./saveProspect.ts";

const OPERATION = "log_activity";
const SOURCE = "mcp";
const MAX_TASK_TYPE_LENGTH = 63;
const MAX_SOURCE_URL_LENGTH = 2048;

export interface LoggedActivity {
  event_id: number;
  task_id: number | null;
  replayed: boolean;
}

const followUpSchema = z.strictObject({
  text: z
    .string()
    .trim()
    .min(1)
    .max(MAX_SUMMARY_LENGTH)
    .describe("What to do next"),
  due_date: z.iso
    .datetime({ offset: true })
    .describe("ISO 8601 time with an offset, such as 2030-01-02T09:00:00Z"),
  type: z
    .string()
    .trim()
    .min(1)
    .max(MAX_TASK_TYPE_LENGTH)
    .optional()
    .describe("Task type of the CRM, such as call or email"),
  owner_sales_id: recordId
    .optional()
    .describe("Sales id of the owner. Leave out to own it yourself"),
});

export const activitySchema = z
  .strictObject({
    request_key: requestKey.describe(
      "Unique key you choose for this activity. Send the same key and the same input to retry it safely",
    ),
    channel: z.enum(["call", "text", "note", "email", "meeting"]),
    outcome: z
      .enum([
        "spoke",
        "left_message",
        "no_answer",
        "wrong_number",
        "went_well",
        "no_decision",
        "did_not_show",
      ])
      .optional()
      .describe(
        "How it went. For a call: spoke, left_message, no_answer or wrong_number. For a meeting: went_well, no_decision or did_not_show. Other channels take none",
      ),
    direction: z
      .enum(["inbound", "outbound"])
      .describe("inbound when they reached out, outbound when sales did"),
    occurred_at: z
      .string()
      .describe("ISO 8601 time with an offset, such as 2026-01-02T09:00:00Z"),
    summary: z
      .string()
      .describe(
        `Short sales summary in your own words, at most ${MAX_SUMMARY_LENGTH} characters`,
      ),
    source_url: z
      .string()
      .max(MAX_SOURCE_URL_LENGTH)
      .optional()
      .describe("Private Google Mail or Calendar link to the original"),
    provider_id: recordId
      .optional()
      .describe("CRM id of the provider (contact) who took part"),
    organization_id: recordId
      .optional()
      .describe("CRM id of the organization (company)"),
    deal_id: recordId.optional().describe("CRM id of the deal"),
    matched_channel: channelSchema
      .optional()
      .describe(
        "Email or phone number that told you who took part. Always pass it when that is how you chose the provider or organization",
      ),
    follow_up: followUpSchema
      .optional()
      .describe("Next step to schedule as a task on the provider"),
  })
  .superRefine(({ provider_id, organization_id, follow_up }, context) => {
    const refuse = (message: string) =>
      context.addIssue({ code: "custom", path: ["provider_id"], message });
    if (provider_id === undefined && organization_id === undefined) {
      refuse("Provide provider_id, organization_id or both");
    }
    if (provider_id === undefined && follow_up) {
      refuse("Provide the provider_id that the follow_up is for");
    }
  });

type ActivityInput = z.infer<typeof activitySchema>;
type ActivityTargets = Pick<
  ActivityInput,
  "provider_id" | "organization_id" | "deal_id"
>;

const TIME_RULE =
  "occurred_at must be a real ISO 8601 time with an offset, to the microsecond at most, and at most 24 hours ahead";

const FIELD_RULES: Partial<Record<FieldError["field"], string>> = {
  occurred_at: TIME_RULE,
  source_url:
    "source_url must be a private Google Mail or Calendar link, without a sharing token",
  summary: `summary must have 1 to ${MAX_SUMMARY_LENGTH} characters`,
};

// validateSalesSummary requires a link and participants, which an activity may lack.
const REQUIRED_FIELD_FILLERS = {
  source_url: "https://mail.google.com/",
  participant_ids: [{ kind: "contact", id: 1 }],
};

export const forbidden = (reasons: ReasonCode[]) =>
  new RefusedRequest(
    `Remove the ${reasons.join(", ").replaceAll("_", " ")}: the CRM holds sales facts only.`,
  );

export function checkContent(
  input: Pick<
    ActivityInput,
    "direction" | "occurred_at" | "summary" | "source_url" | "follow_up"
  >,
): SalesSummaryRecord {
  const { direction, occurred_at, summary, source_url, follow_up } = input;
  const taskReasons = [follow_up?.text, follow_up?.type].flatMap((text) =>
    findTextReasons(text ?? ""),
  );
  if (taskReasons.length > 0) throw forbidden(taskReasons);

  const result = validateSalesSummary({
    ...REQUIRED_FIELD_FILLERS,
    direction,
    // A finer time may belong to a saved key, so assertStorableTime refuses it only after the key check.
    occurred_at: toMicroseconds(occurred_at),
    summary,
    ...(source_url !== undefined && { source_url }),
  });
  if (result.status === "review") throw forbidden(result.reasons);
  if (result.status === "rejected") {
    const rules = result.errors.map(
      ({ field }) => FIELD_RULES[field] ?? `${field} is invalid`,
    );
    throw new RefusedRequest(`${rules.join(". ")}.`);
  }
  return result.record;
}

export function assertStorableTime({
  occurred_at,
}: Pick<ActivityInput, "occurred_at">) {
  if (isFinerThanMicroseconds(occurred_at)) {
    throw new RefusedRequest(`${TIME_RULE}.`);
  }
}

export async function assertVisibleTargets(
  query: SqlQuery,
  input: ActivityTargets,
) {
  const targets = [
    ["provider", "contacts", input.provider_id],
    ["organization", "companies", input.organization_id],
    ["deal", "deals", input.deal_id],
  ] as const;
  for (const [type, table, id] of targets) {
    if (id === undefined) continue;
    const rows = await query(`select id from public.${table} where id = $1`, [
      id,
    ]);
    if (rows.length === 0) {
      throw new RefusedRequest(
        `${type} ${id} was not found, or you cannot access it.`,
      );
    }
  }
}

async function assertActiveOwner(query: SqlQuery, ownerId: number | undefined) {
  if (ownerId === undefined) return;
  const rows = await query(
    "select id from public.sales where id = $1 and not disabled",
    [ownerId],
  );
  if (rows.length === 0) {
    throw new RefusedRequest(
      `owner_sales_id ${ownerId} is not an active teammate you can access. Leave it out to own the follow-up yourself.`,
    );
  }
}

// Same rule as the email_reply_matches view, for phone numbers too.
const CHANNEL_OWNER_SQL = `
  select
    coalesce(
      count(company_id) = 0 and count(distinct contact_id) = 1
        and bool_or(retired_at is null) and min(contact_id) = $3::bigint,
      false
    ) as is_provider,
    coalesce(bool_or(company_id = $4::bigint and retired_at is null), false) as is_organization
  from public.contact_channel_entries
  where kind = $1::text and channel_key = crm_private.channel_key($1::text, $2::text)`;

export async function assertResolvedChannel(
  query: SqlQuery,
  {
    matched_channel,
    provider_id,
    organization_id,
  }: ActivityTargets & Pick<ActivityInput, "matched_channel">,
) {
  if (!matched_channel) return;
  const [owner] = (await query(CHANNEL_OWNER_SQL, [
    matched_channel.kind,
    matched_channel.value,
    provider_id ?? null,
    organization_id ?? null,
  ])) as { is_provider: boolean; is_organization: boolean }[];
  if (provider_id !== undefined && !owner.is_provider) {
    throw new RefusedRequest(
      `matched_channel does not identify provider ${provider_id}: it is shared, retired, unknown or someone else's. Ask the user who took part, or log a shared practice channel on its organization_id only.`,
    );
  }
  if (provider_id === undefined && !owner.is_organization) {
    throw new RefusedRequest(
      `matched_channel is not a current channel of organization ${organization_id}. Look it up with find_prospects.`,
    );
  }
}

async function assertVisibleEvent(query: SqlQuery, eventId: number) {
  const rows = await query(
    "select id from public.crm_activity_events where id = $1",
    [eventId],
  );
  if (rows.length === 0) {
    throw new RefusedRequest(
      "This request_key was already used, but its activity was deleted or you cannot access it.",
    );
  }
}

const followUpTask = ({ provider_id, deal_id, follow_up }: ActivityInput) =>
  follow_up && {
    contact_id: provider_id,
    deal_id,
    sales_id: follow_up.owner_sales_id,
    text: follow_up.text,
    due_date: new Date(follow_up.due_date).toISOString(),
    type: follow_up.type,
  };

const memberScopedEventId = (userId: string, key: string) => `${userId}:${key}`;

async function recordEvent(
  query: SqlQuery,
  input: ActivityInput,
  event: object,
): Promise<number> {
  assertStorableTime(input);
  await assertVisibleTargets(query, input);
  await assertResolvedChannel(query, input);
  await assertActiveOwner(query, input.follow_up?.owner_sales_id);
  const [{ event_id, replayed }] = (await query(
    "select event_id, replayed from public.log_crm_activity($1::jsonb)",
    [JSON.stringify(event)],
  )) as { event_id: number; replayed: boolean }[];
  if (replayed) throw new RefusedRequest(KEY_CONFLICT);
  return event_id;
}

async function logOnce(
  query: SqlQuery,
  input: ActivityInput,
  { direction, occurred_at, summary, source_url }: SalesSummaryRecord,
  userId: string,
): Promise<LoggedActivity> {
  const { request_key } = input;
  const facts = {
    channel: input.channel,
    outcome: input.outcome,
    direction,
    occurred_at,
    contact_id: input.provider_id,
    company_id: input.organization_id,
    deal_id: input.deal_id,
  };
  const task = followUpTask(input);
  const { payload, legacyPayload } = timedPayloads(
    { ...facts, follow_up: task },
    input.occurred_at,
  );
  // Before the target checks, because a merge or a deletion can remove an original target.
  const { replayed, result_entity_id } = await claimRequest(query, {
    operation: OPERATION,
    key: request_key,
    payload,
    legacyPayload,
  });

  let event_id = result_entity_id;
  if (replayed) {
    await assertVisibleEvent(query, event_id);
  } else {
    event_id = await recordEvent(query, input, {
      ...facts,
      source: SOURCE,
      source_event_id: memberScopedEventId(userId, request_key),
      summary,
      source_url: input.source_url === undefined ? null : source_url,
    });
    await query(
      `select crm_private.complete_request_key(
         $1, $2, crm_private.request_payload_hash($3::jsonb), 'crm_activity_events', $4, gen_random_uuid()
       )`,
      [OPERATION, request_key, JSON.stringify(payload), event_id],
    );
  }
  if (!task) return { event_id, task_id: null, replayed };

  const saved = await runTaskCommand(query, request_key, "create_task", task);
  if (saved.replayed !== replayed) throw new RefusedRequest(KEY_CONFLICT);
  return { event_id, task_id: saved.task_id, replayed };
}

export const logActivity: CrmTool<
  McpServer,
  { postgres: RlsPostgres; userId: string }
> = {
  name: "log_activity",
  action: "edit",
  register(server, { postgres, userId }) {
    server.registerTool(
      "log_activity",
      {
        title: "Log Activity",
        description: `Record one call, text, note, email or meeting with a provider or organization and, with follow_up, schedule the next step as a task. The call saves everything or nothing. It does not send anything.

Name the provider only when you know who took part. A shared practice channel never tells which provider it reached: log it on organization_id only. When you chose the provider from an email or phone number, pass it as matched_channel so that the CRM can check it.

Returns the stable event_id, and the task_id of the follow-up or null. When replayed is true, an earlier call with this request_key already saved it and nothing was written again: the stored summary stays as first written.

Never include patient or dispute details, raw mail, quoted threads or attachments.`,
        inputSchema: activitySchema,
        annotations: { destructiveHint: false, idempotentHint: true },
      },
      async (input) => {
        // eslint-disable-next-line no-console
        console.log(
          `[MCP log_activity] user=${userId} channel=${input.channel} direction=${input.direction}`,
        );
        try {
          const content = checkContent(input);
          return toolAnswer(
            await postgres.transaction((query) =>
              logOnce(query, input, content, userId),
            ),
          );
        } catch (error) {
          const refusal = refusalOf(error);
          if (refusal) {
            return toolError(`Error: nothing was written. ${refusal}`);
          }
          logToolError("log_activity", userId, error);
          return toolError(
            "Error: could not log the activity. Try again with the same request_key: a write that already went through is not repeated.",
          );
        }
      },
    );
  },
};
