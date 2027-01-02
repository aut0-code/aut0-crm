import { sql } from "../_vendor/esm/kysely.js";
import { z } from "../_vendor/esm/zod.js";
import {
  ASSISTANT_TASKS,
  AssistantInput,
  generate,
  readAssistantConfig,
  type AssistantConfig,
  type AssistantResult,
  type AssistantTask,
  type AssistantUsage,
} from "../_shared/assistant.ts";
import {
  AuthMiddleware,
  PrincipalMiddleware,
  UserMiddleware,
} from "../_shared/authentication.ts";
import { corsHeaders, OptionsMiddleware } from "../_shared/cors.ts";
import { db } from "../_shared/db.ts";
import { createErrorResponse } from "../_shared/utils.ts";

const ERRORS = {
  assistant_invalid_input: [
    400,
    "The request or a CRM value is not valid for the assistant",
  ],
  assistant_forbidden: [403, "Only people can use the assistant"],
  assistant_not_found: [404, "The CRM record was not found"],
  assistant_output_refused: [422, "The answer was refused. Try again"],
  assistant_daily_limit: [429, "You reached today's assistant limit"],
  assistant_unavailable: [500, "The assistant request could not be processed"],
  assistant_invalid_output: [502, "The assistant gave an unusable answer"],
  assistant_refused: [502, "The assistant declined to answer"],
  assistant_upstream_error: [502, "The assistant service failed"],
  assistant_off: [503, "The assistant is off"],
  assistant_timeout: [504, "The assistant took too long to answer"],
} as const satisfies Record<string, readonly [number, string]>;

type ErrorCode = keyof typeof ERRORS;
type Refusal = {
  ok: false;
  code: ErrorCode;
  status?: number;
  usage?: AssistantUsage;
  attempts?: number;
};
type Outcome = Refusal | AssistantResult;

const refuse = (code: ErrorCode, status?: number): Refusal => ({
  ok: false,
  code,
  status,
});

const id = z.int().positive();
const AssistantRequest = z.discriminatedUnion("task", [
  z.strictObject({
    task: z.literal("email_draft"),
    kind: z.enum(["first", "follow_up"]),
    contact_id: id,
    deal_id: id.optional(),
  }),
  z.strictObject({
    task: z.literal("meeting_brief"),
    contact_id: id,
    meeting_id: id,
    deal_id: id.optional(),
  }),
  z.strictObject({
    task: z.literal("reply_suggestion"),
    contact_id: id,
    activity_id: id,
    deal_id: id.optional(),
  }),
]);
type AssistantRequest = z.infer<typeof AssistantRequest>;

const readFacts = async (
  salesId: number,
  {
    contact_id,
    deal_id = null,
  }: { contact_id: number; deal_id?: number | null },
): Promise<unknown> => {
  const { rows } = await sql<{ facts: unknown }>`
    select jsonb_build_object(
      'role', contact.title,
      'practice', company.name,
      'state', company.state_abbr,
      'size', company.size::text,
      'current_vendor', company.vendor_name,
      'deal_stage', deal.stage,
      'research_summary', (
        select research.sales_profile
        from public.contact_research as research
        where research.contact_id = contact.id
        order by research.captured_at desc nulls last
        limit 1
      ),
      'activity_summaries', (
        select coalesce(jsonb_agg(jsonb_build_object(
          'channel', recent.channel,
          'direction', recent.direction,
          'occurred_at', recent.occurred_at,
          'summary', recent.summary
        ) order by recent.occurred_at desc, recent.id desc), '[]')
        from (
          select event.id, event.channel, event.direction, event.occurred_at, event.summary
          from public.crm_activity_events as event
          where event.contact_id = contact.id
            and event.channel <> 'note'
            and event.fixture_run_id is not distinct from actor.fixture_run_id
          order by event.occurred_at desc, event.id desc
          limit 3
        ) as recent
      )
    ) as facts
    from public.sales as actor
    join public.contacts as contact
      on contact.id = ${contact_id}
      and contact.fixture_run_id is not distinct from actor.fixture_run_id
    left join public.companies as company
      on company.id = contact.company_id
      and company.fixture_run_id is not distinct from actor.fixture_run_id
    left join public.deals as deal
      on deal.id = ${deal_id}::bigint
      and deal.archived_at is null
      and contact.id = any(deal.contact_ids)
      and deal.fixture_run_id is not distinct from actor.fixture_run_id
    where actor.id = ${salesId}
      and (${deal_id}::bigint is null or deal.id is not null)
  `.execute(db);
  return rows[0]?.facts;
};

const readMeeting = async (
  salesId: number,
  { contact_id, meeting_id }: { contact_id: number; meeting_id: number },
): Promise<unknown> => {
  const { rows } = await sql<{ summary: string; at: string }>`
    select meeting.title as summary, to_jsonb(meeting.starts_at) #>> '{}' as at
    from public.sales as actor
    join public.crm_meetings as meeting
      on meeting.id = ${meeting_id}
      and meeting.kind = 'prospect'
      and meeting.fixture_run_id is not distinct from actor.fixture_run_id
    join public.crm_meeting_guests as guest
      on guest.meeting_id = meeting.id
      and guest.contact_id = ${contact_id}
      and guest.fixture_run_id is not distinct from actor.fixture_run_id
    where actor.id = ${salesId}
  `.execute(db);
  return rows[0];
};

const readReplySummary = async (
  salesId: number,
  { contact_id, activity_id }: { contact_id: number; activity_id: number },
): Promise<string | undefined> => {
  const { rows } = await sql<{ summary: string }>`
    select event.summary
    from public.sales as actor
    join public.crm_activity_events as event
      on event.id = ${activity_id}
      and event.contact_id = ${contact_id}
      and event.direction = 'inbound'
      and event.channel <> 'note'
      and event.fixture_run_id is not distinct from actor.fixture_run_id
    where actor.id = ${salesId}
  `.execute(db);
  return rows[0]?.summary;
};

const readInput = async (
  salesId: number,
  request: AssistantRequest,
): Promise<object | undefined> => {
  const facts = await readFacts(salesId, request);
  if (!facts) return undefined;
  switch (request.task) {
    case "email_draft":
      return { task: request.task, kind: request.kind, facts };
    case "meeting_brief": {
      const meeting = await readMeeting(salesId, request);
      return meeting ? { task: request.task, facts, meeting } : undefined;
    }
    case "reply_suggestion": {
      const reply_summary = await readReplySummary(salesId, request);
      return reply_summary === undefined
        ? undefined
        : { task: request.task, facts, reply_summary };
    }
  }
};

const claimRequest = async (
  salesId: number,
  task: AssistantTask,
  dailyLimit: number,
): Promise<bigint | null> => {
  const { rows } = await sql<{ id: bigint | null }>`
    select crm_private.claim_assistant_request(${salesId}, ${task}, ${dailyLimit}) as id
  `.execute(db);
  return rows[0].id;
};

const finishRequest = (
  requestId: bigint,
  outcome: "ok" | ErrorCode,
  { usage, attempts }: Pick<AssistantResult, "usage" | "attempts">,
) =>
  sql`
    update crm_private.assistant_requests
    set outcome = ${outcome}, finished_at = now(), input_tokens = ${usage.inputTokens},
      output_tokens = ${usage.outputTokens}, attempts = ${attempts}
    where id = ${requestId} and outcome = 'pending'
  `.execute(db);

export type AssistantDeps = {
  getEnv: (name: string) => string | undefined;
  fetch: typeof globalThis.fetch;
  timeoutMs?: number;
};

const generateClaimed = async (
  requestId: bigint,
  config: AssistantConfig,
  input: AssistantInput,
  { fetch, timeoutMs }: AssistantDeps,
): Promise<AssistantResult> => {
  try {
    const result = await generate(config, input, { fetch, timeoutMs });
    await finishRequest(requestId, result.ok ? "ok" : result.code, result);
    return result;
  } catch (error) {
    await finishRequest(requestId, "assistant_upstream_error", {
      usage: { inputTokens: 0, outputTokens: 0 },
      attempts: 0,
    });
    throw error;
  }
};

const writeText = async (
  salesId: number,
  request: AssistantRequest,
  config: Extract<AssistantConfig, { enabled: true }>,
  deps: AssistantDeps,
): Promise<Outcome> => {
  const facts = await readInput(salesId, request);
  if (!facts) return refuse("assistant_not_found");
  const input = AssistantInput.safeParse(facts);
  if (!input.success) return refuse("assistant_invalid_input", 422);
  const requestId = await claimRequest(
    salesId,
    request.task,
    config.dailyLimit,
  );
  if (requestId === null) return refuse("assistant_daily_limit");
  return generateClaimed(requestId, config, input.data, deps);
};

const respondWithData = (data: object): Response =>
  new Response(JSON.stringify({ data }), {
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      ...corsHeaders,
    },
  });

const respond = (
  salesId: number,
  outcome: Outcome,
  task?: AssistantTask,
): Response => {
  const code = outcome.ok ? "ok" : outcome.code;
  const { usage, attempts } = outcome;
  console.warn(
    "assistant",
    JSON.stringify({ salesId, task, code, ...usage, attempts }),
  );
  if (!outcome.ok) {
    const [status, message] = ERRORS[outcome.code];
    return createErrorResponse(
      ("status" in outcome && outcome.status) || status,
      message,
      { code },
    );
  }
  const { output, needsCheck, unverified } = outcome;
  return respondWithData({ output, needs_check: needsCheck, unverified });
};

const handlePost = async (
  req: Request,
  salesId: number,
  deps: AssistantDeps,
): Promise<Response> => {
  const config = readAssistantConfig(deps.getEnv);
  if (!config.enabled) return respond(salesId, refuse("assistant_off"));
  const parsed = AssistantRequest.safeParse(
    await req.json().catch(() => undefined),
  );
  if (!parsed.success) {
    return respond(salesId, refuse("assistant_invalid_input"));
  }
  const outcome = await writeText(salesId, parsed.data, config, deps).catch(
    () => refuse("assistant_unavailable"),
  );
  return respond(salesId, outcome, parsed.data.task);
};

const handleGet = ({ getEnv }: AssistantDeps): Response => {
  const { enabled } = readAssistantConfig(getEnv);
  return respondWithData({ enabled, tasks: enabled ? ASSISTANT_TASKS : [] });
};

export const createAssistantHandler =
  (deps: AssistantDeps) =>
  async (req: Request): Promise<Response> =>
    OptionsMiddleware(req, (req) =>
      AuthMiddleware(req, (req) =>
        UserMiddleware(req, async (req, user) => {
          if (req.method !== "GET" && req.method !== "POST") {
            return createErrorResponse(405, "Method Not Allowed");
          }
          return PrincipalMiddleware("read")(
            req,
            user,
            async (req, principal) => {
              if (principal.kind !== "human") {
                const code = "assistant_forbidden";
                return createErrorResponse(...ERRORS[code], { code });
              }
              return req.method === "GET"
                ? handleGet(deps)
                : handlePost(req, principal.saleId, deps);
            },
          );
        }),
      ),
    );

Deno.serve(
  createAssistantHandler({
    getEnv: (name) => Deno.env.get(name),
    fetch: globalThis.fetch,
  }),
);
