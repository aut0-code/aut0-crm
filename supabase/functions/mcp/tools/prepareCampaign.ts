import type { McpServer } from "npm:@modelcontextprotocol/server@2.3.1";
import { z } from "npm:zod@^4.3.6";
import {
  findKeyReasons,
  findTextReasons,
  hasVisibleText,
  type ReasonCode,
} from "../../_shared/salesPrivacy.ts";
import { hintOf, RefusedRequest, refusalOf } from "../crmCommands.ts";
import type { CrmTool } from "../registry.ts";
import type { RlsPostgres, SqlQuery } from "../rlsPostgres.ts";
import { logToolError, toolAnswer, toolError } from "../toolErrors.ts";
import { recordId } from "./findProspects.ts";
import { writeOnce } from "./manageOpportunity.ts";
import { requestKey } from "./saveProspect.ts";

const MAX_PEOPLE = 1000;
const MAX_PEOPLE_PER_CALL = 50;
const MAX_STEPS = 5;
const MAX_NAME_LENGTH = 120;
const MAX_GOAL_LENGTH = 500;
const MAX_PURPOSE_LENGTH = 200;
const MAX_DAY_OFFSET = 365;
const MAX_SUBJECT_LENGTH = 200;
const MAX_BODY_LENGTH = 4000;
const MAX_FILTERS = 50;
const MAX_FILTER_LENGTH = 200;

const NOT_FOUND = "The campaign was not found, or you cannot access it.";

const OWNER_NOT_CONNECTED =
  "The owner must be an active teammate with a connected sending inbox.";

interface Exclusions {
  excluded: { provider_id: number; reason: string }[];
  excluded_counts: Record<string, number>;
}

export interface AudiencePreview extends Exclusions {
  included: { provider_id: number; chosen_address: string }[];
}

interface CampaignPerson {
  person_id: number;
  provider_id: number;
  chosen_address: string;
  state: "included" | "removed" | "stopped";
  stop_reason: string | null;
}

interface CampaignSummary {
  campaign_id: number;
  status: string;
  version: string;
  steps: {
    step_id: number;
    step_order: number;
    day_offset: number;
    purpose: string;
  }[];
  people: CampaignPerson[];
}

export interface PreparedCampaign extends Omit<CampaignSummary, "people"> {
  audience?: Exclusions & {
    included: Omit<CampaignPerson, "state" | "stop_reason">[];
  };
  replayed: boolean;
}

export interface CampaignView extends CampaignSummary {
  name: string;
  goal: string | null;
  audience_filter: Record<string, unknown>;
  owner_sales_id: number;
  approval_round: number;
  messages: z.infer<typeof messageSchema>[];
  decisions: {
    approval_round: number;
    decision: "approved" | "rejected";
    reason: string | null;
    decided_at: string;
    decider_sales_id: number;
  }[];
  prepared_by: {
    actor_type: "human" | "agent" | "system";
    actor_id: string;
    sales_id: number | null;
    prepared_at: string;
  }[];
}

const campaignId = recordId.describe("CRM id of the campaign");

const providerIds = z
  .array(recordId)
  .min(1)
  .max(MAX_PEOPLE)
  .describe("CRM ids of the providers (contacts) to consider");

const filterText = z.string().max(MAX_FILTER_LENGTH);

const contentFields = {
  name: z.string().max(MAX_NAME_LENGTH).describe("Name of the campaign"),
  goal: z
    .string()
    .max(MAX_GOAL_LENGTH)
    .optional()
    .describe("What the campaign should achieve"),
  audience_filter: z
    .record(
      filterText,
      z.union([
        filterText,
        z.number(),
        z.boolean(),
        z.array(filterText).max(MAX_FILTERS),
      ]),
    )
    .refine(
      (filter) => Object.keys(filter).length <= MAX_FILTERS,
      `Give at most ${MAX_FILTERS} filters`,
    )
    .optional()
    .describe(
      "A note of how you chose the audience, such as {state: 'TX'}. It selects nobody: provider_ids does",
    ),
  provider_ids: providerIds
    .optional()
    .describe(
      "CRM ids of the providers (contacts) for the campaign. Replaces the whole people list and drops every message",
    ),
  steps: z
    .array(
      z.strictObject({
        day_offset: z
          .number()
          .int()
          .min(0)
          .max(MAX_DAY_OFFSET)
          .describe("Days after a person's first day. Each step is later"),
        purpose: z
          .string()
          .max(MAX_PURPOSE_LENGTH)
          .describe("What this email is for"),
      }),
    )
    .min(1)
    .max(MAX_STEPS)
    .optional()
    .describe(
      "The complete list of emails each person gets, in order. A changed list drops every message",
    ),
};

const existingCampaign = {
  campaign_id: campaignId,
  expected_version: z
    .string()
    .min(1)
    .describe("version of the campaign when you last read it"),
};

const createSchema = z.strictObject({
  type: z.literal("create_campaign"),
  owner_sales_id: recordId.describe(
    "CRM id of the teammate (sales) who owns the campaign. It sends from their connected inbox",
  ),
  ...contentFields,
});

const reviseSchema = z
  .strictObject({
    type: z.literal("revise_campaign"),
    ...existingCampaign,
    ...contentFields,
    name: contentFields.name.optional(),
    remove_person_ids: z
      .array(recordId)
      .min(1)
      .max(MAX_PEOPLE)
      .optional()
      .describe("person_id of each person to take out, keeping the others"),
  })
  .refine(
    ({ provider_ids, remove_person_ids }) =>
      provider_ids === undefined || remove_person_ids === undefined,
    {
      path: ["remove_person_ids"],
      message:
        "Provide provider_ids or remove_person_ids, not both: provider_ids already replaces the list",
    },
  );

const messageSchema = z.strictObject({
  person_id: recordId.describe("person_id of the person in the campaign"),
  step_id: recordId.describe("step_id of the campaign step"),
  subject: z
    .string()
    .max(MAX_SUBJECT_LENGTH)
    .regex(/^[^\r\n]*$/, "Provide a subject on one line"),
  body: z
    .string()
    .max(MAX_BODY_LENGTH)
    .describe("Exact message for this person"),
});

const messagesSchema = z.strictObject({
  type: z.literal("set_campaign_messages"),
  ...existingCampaign,
  messages: z
    .array(messageSchema)
    .min(1)
    .max(MAX_PEOPLE_PER_CALL * MAX_STEPS)
    .refine(
      (messages) =>
        new Set(messages.map(({ person_id }) => person_id)).size <=
        MAX_PEOPLE_PER_CALL,
      `Write to at most ${MAX_PEOPLE_PER_CALL} people in one call`,
    )
    .refine(
      (messages) =>
        new Set(
          messages.map(({ person_id, step_id }) => `${person_id}:${step_id}`),
        ).size === messages.length,
      "Give one message for each person and step",
    )
    .describe(
      `Messages for up to ${MAX_PEOPLE_PER_CALL} people. Messages you leave out stay as they are`,
    ),
});

const submitSchema = z.strictObject({
  type: z.literal("submit_for_approval"),
  ...existingCampaign,
});

const prepareSchema = z.strictObject({
  request_key: requestKey.describe(
    "Unique key you choose for this operation. Send the same key and the same input to retry it safely",
  ),
  operation: z.discriminatedUnion("type", [
    createSchema,
    reviseSchema,
    messagesSchema,
    submitSchema,
  ]),
});

const previewSchema = z.strictObject({
  provider_ids: providerIds,
  campaign_id: campaignId
    .optional()
    .describe("Campaign the people are for, if it exists already"),
});

const readSchema = z.strictObject({ campaign_id: campaignId });

type Operation = z.infer<typeof prepareSchema>["operation"];
type ContentInput = Partial<
  Pick<
    z.infer<typeof createSchema>,
    "name" | "goal" | "audience_filter" | "provider_ids" | "steps"
  >
>;

const describeReason = (reason: ReasonCode) =>
  reason === "unrelated_content"
    ? "quoted mail or bulk-mail wording, such as unsubscribe"
    : reason.replaceAll("_", " ");

function refuseReasons(label: string, reasons: ReasonCode[]) {
  if (reasons.length === 0) return;
  const found = [...new Set(reasons)].map(describeReason).join(", ");
  throw new RefusedRequest(`${label}: remove the ${found}.`);
}

function checkTexts(label: string, texts: string[]) {
  if (!texts.every(hasVisibleText)) {
    throw new RefusedRequest(`${label}: every text must have visible text.`);
  }
  refuseReasons(
    label,
    texts.flatMap((text) => findTextReasons(text)),
  );
}

function checkContent({
  name,
  goal,
  audience_filter = {},
  steps = [],
}: ContentInput) {
  if (name !== undefined) checkTexts("name", [name]);
  if (goal !== undefined) checkTexts("goal", [goal]);
  for (const [index, { purpose }] of steps.entries()) {
    checkTexts(`step ${index + 1} purpose`, [purpose]);
  }
  refuseReasons(
    "audience_filter",
    Object.entries(audience_filter).flatMap(([key, value]) => [
      ...findKeyReasons(key),
      ...[key, value].flat().flatMap((text) => findTextReasons(String(text))),
    ]),
  );
}

function checkOperation(operation: Operation) {
  if (operation.type === "set_campaign_messages") {
    for (const { person_id, step_id, subject, body } of operation.messages) {
      checkTexts(`Message for person_id ${person_id}, step_id ${step_id}`, [
        subject,
        body,
      ]);
    }
  } else if (operation.type !== "submit_for_approval") {
    checkContent(operation);
  }
}

async function assertVisibleProviders(query: SqlQuery, ids: number[]) {
  const rows = (await query(
    `select wanted.id from unnest($1::bigint[]) as wanted(id)
     where not exists (select 1 from public.contacts as contact where contact.id = wanted.id)
     order by wanted.id limit 1`,
    [ids],
  )) as { id: number }[];
  if (rows.length > 0) {
    throw new RefusedRequest(
      `provider ${rows[0].id} was not found, or you cannot access it.`,
    );
  }
}

async function previewPeople(
  query: SqlQuery,
  ids: number[],
  campaign_id?: number,
): Promise<AudiencePreview> {
  const [{ preview }] = (await query(
    "select public.preview_campaign_people($1::bigint[], $2) as preview",
    [ids, campaign_id ?? null],
  )) as {
    preview: {
      included: { contact_id: number; chosen_address: string }[];
      excluded: { contact_id: number; reason: string }[];
      excluded_counts: Record<string, number>;
    };
  }[];
  return {
    included: preview.included.map(({ contact_id, chosen_address }) => ({
      provider_id: contact_id,
      chosen_address,
    })),
    excluded: preview.excluded.map(({ contact_id, reason }) => ({
      provider_id: contact_id,
      reason,
    })),
    excluded_counts: preview.excluded_counts,
  };
}

async function setPeopleAndSteps(
  query: SqlQuery,
  campaign_id: number,
  { provider_ids, steps }: ContentInput,
) {
  if (provider_ids) {
    await assertVisibleProviders(query, provider_ids);
    await query("select public.build_campaign_people($1, $2::bigint[])", [
      campaign_id,
      provider_ids,
    ]);
  }
  if (steps) {
    await query("select public.set_campaign_steps($1, $2::jsonb)", [
      campaign_id,
      JSON.stringify(steps),
    ]);
  }
}

async function createCampaign(
  query: SqlQuery,
  operation: z.infer<typeof createSchema>,
): Promise<number> {
  const { owner_sales_id, name, audience_filter = {}, goal } = operation;
  const [{ id }] = (await query(
    "select public.create_campaign_for_owner($1, $2, $3::jsonb, $4) as id",
    [owner_sales_id, name, JSON.stringify(audience_filter), goal ?? null],
  )) as { id: number }[];
  await setPeopleAndSteps(query, id, operation);
  return id;
}

async function reviseCampaign(
  query: SqlQuery,
  operation: z.infer<typeof reviseSchema>,
) {
  const { campaign_id, name, goal, audience_filter, remove_person_ids } =
    operation;
  if ([name, goal, audience_filter].some((field) => field !== undefined)) {
    await query("select public.save_campaign($1::jsonb)", [
      JSON.stringify({ id: campaign_id, name, goal, audience_filter }),
    ]);
  }
  if (remove_person_ids) {
    await query(
      `select public.remove_campaign_person($1, listed.person_id)
       from unnest($2::bigint[]) as listed(person_id)`,
      [campaign_id, remove_person_ids],
    );
  }
  await setPeopleAndSteps(query, campaign_id, operation);
}

async function writeCampaign(
  query: SqlQuery,
  operation: Operation,
): Promise<number> {
  if (operation.type === "create_campaign") {
    return createCampaign(query, operation);
  }
  const { campaign_id, expected_version } = operation;
  await query("select public.assert_campaign_version($1, $2)", [
    campaign_id,
    expected_version,
  ]);
  if (operation.type === "revise_campaign") {
    await reviseCampaign(query, operation);
  } else if (operation.type === "set_campaign_messages") {
    await query("select public.set_campaign_messages($1, $2::jsonb)", [
      campaign_id,
      JSON.stringify(operation.messages),
    ]);
  } else {
    await query("select public.submit_campaign($1)", [campaign_id]);
  }
  return campaign_id;
}

const utc = (column: string) =>
  `to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

const listOf = (
  name: string,
  table: string,
  columns: string,
  order = "item.id",
) => `
  (
    select coalesce(jsonb_agg(to_jsonb(listed) - 'position' order by listed.position), '[]')
    from (
      select row_number() over (order by ${order}) as position, ${columns}
      from public.${table} as item
      where item.campaign_id = campaign.id
    ) as listed
  ) as ${name}`;

// One statement, so the version always belongs to the content read with it.
const campaignSql = (...columns: string[]) => `
  select ${[
    "campaign.id as campaign_id",
    "campaign.status",
    "public.campaign_version(campaign.id) as version",
    listOf(
      "steps",
      "crm_campaign_steps",
      "item.id as step_id, item.step_order, item.day_offset, item.purpose",
      "item.step_order",
    ),
    listOf(
      "people",
      "crm_campaign_people",
      "item.id as person_id, item.contact_id as provider_id, item.chosen_address, item.state, item.stop_reason",
    ),
    ...columns,
  ].join(", ")}
  from public.crm_campaigns as campaign
  where campaign.id = $1`;

const SUMMARY_SQL = campaignSql();

const VIEW_SQL = campaignSql(
  "campaign.name, campaign.goal, campaign.audience_filter, campaign.owner_sales_id, campaign.approval_round",
  listOf(
    "messages",
    "crm_campaign_messages",
    "item.person_id, item.step_id, item.subject, item.body",
    "item.person_id, item.step_id",
  ),
  listOf(
    "decisions",
    "crm_campaign_decisions",
    `item.approval_round, item.decision, item.reason, ${utc("item.decided_at")} as decided_at, item.decider_sales_id`,
  ),
  listOf(
    "prepared_by",
    "crm_campaign_preparers",
    `item.actor_type, item.actor_id, item.sales_id, ${utc("item.prepared_at")} as prepared_at`,
  ),
);

async function readOne<Row>(
  query: SqlQuery,
  sql: string,
  campaign_id: number,
): Promise<Row> {
  const [row] = (await query(sql, [campaign_id])) as Row[];
  if (!row) throw new RefusedRequest(NOT_FOUND);
  return row;
}

async function prepare(
  query: SqlQuery,
  key: string,
  operation: Operation,
): Promise<PreparedCampaign> {
  const { type, ...payload } = operation;
  const { id, replayed } = await writeOnce(
    query,
    { operation: type, key, payload },
    "crm_campaigns",
    async () => ({
      id: await writeCampaign(query, operation),
      replayed: false,
    }),
  );
  const { people, ...summary } = await readOne<CampaignSummary>(
    query,
    SUMMARY_SQL,
    id,
  );
  // A replay cannot judge the people again: they may have changed since the first call, or be gone.
  if (replayed || !("provider_ids" in operation) || !operation.provider_ids) {
    return { ...summary, replayed };
  }
  const { excluded, excluded_counts } = await previewPeople(
    query,
    operation.provider_ids,
    id,
  );
  const included = people
    .filter(({ state }) => state === "included")
    .map(({ person_id, provider_id, chosen_address }) => ({
      person_id,
      provider_id,
      chosen_address,
    }));
  return {
    ...summary,
    audience: { included, excluded, excluded_counts },
    replayed,
  };
}

const EXCLUSIONS_HELP = `Each provider left out has one reason:
- do_not_contact: nobody may contact them.
- no_direct_address: no usable direct email address is on file.
- shared_address: only a shared practice address is available.
- contacted_recently: someone contacted them in the last 30 days.
- in_running_campaign: another approved, running or paused campaign includes them.
- closed_deal: they are on a won or lost deal.
- duplicate_address: another provider in the list has the same address.`;

type CampaignTool = CrmTool<
  McpServer,
  { postgres: RlsPostgres; userId: string }
>;

export const previewCampaignAudience: CampaignTool = {
  name: "preview_campaign_audience",
  action: "read",
  register(server, { postgres, userId }) {
    server.registerTool(
      "preview_campaign_audience",
      {
        title: "Preview Campaign Audience",
        description: `Check which providers a campaign could include, the address it would use for each, and why the others are left out. It saves nothing.

${EXCLUSIONS_HELP}`,
        inputSchema: previewSchema,
        annotations: { readOnlyHint: true },
      },
      async ({ provider_ids, campaign_id }) => {
        // eslint-disable-next-line no-console
        console.log(
          `[MCP preview_campaign_audience] user=${userId} providers=${provider_ids.length}`,
        );
        try {
          return toolAnswer(
            await postgres.transaction(
              async (query) => {
                await assertVisibleProviders(query, provider_ids);
                return previewPeople(query, provider_ids, campaign_id);
              },
              { readOnly: true },
            ),
          );
        } catch (error) {
          const refusal = refusalOf(error);
          if (refusal) return toolError(`Error: ${refusal}`);
          logToolError("preview_campaign_audience", userId, error);
          return toolError("Error: could not preview the audience. Try again.");
        }
      },
    );
  },
};

export const prepareCampaign: CampaignTool = {
  name: "prepare_campaign",
  action: "edit",
  register(server, { postgres, userId }) {
    server.registerTool(
      "prepare_campaign",
      {
        title: "Prepare Campaign",
        description: `Prepare an email campaign with a personal message for each person, and send it for approval. It never approves, starts or sends anything, and it cannot change inboxes or sending settings: a person does that in the CRM. Each call saves everything or nothing.

- create_campaign opens a draft for an owner, who must be a teammate with a connected inbox.
- revise_campaign changes only the fields you give.
- set_campaign_messages writes the exact message of up to ${MAX_PEOPLE_PER_CALL} people.
- submit_for_approval sends a complete draft to a human approver. If something is missing, the answer names it.

Changing the people, steps or messages of a submitted or approved campaign returns it to draft, so it needs approval again.

Returns the campaign_id, status, steps and the version to pass as expected_version next. With provider_ids it also returns the audience: the person_id of everyone included, and who is left out and why. When replayed is true, an earlier call with this request_key already saved this, nothing was written again, and the answer shows the campaign as it is now, without the audience. Read its people with read_campaign, and check who would be left out today with preview_campaign_audience.

${EXCLUSIONS_HELP}

Never include patient, claim or dispute details, quoted mail, attachments or unsubscribe text.`,
        inputSchema: prepareSchema,
        annotations: { destructiveHint: false, idempotentHint: true },
      },
      async ({ request_key, operation }) => {
        // eslint-disable-next-line no-console
        console.log(
          `[MCP prepare_campaign] user=${userId} operation=${operation.type}`,
        );
        try {
          checkOperation(operation);
          return toolAnswer(
            await postgres.transaction((query) =>
              prepare(query, request_key, operation),
            ),
          );
        } catch (error) {
          const refusal =
            hintOf(error) === "crm_campaign_owner_not_connected"
              ? OWNER_NOT_CONNECTED
              : refusalOf(error);
          if (refusal) {
            return toolError(`Error: nothing was written. ${refusal}`);
          }
          logToolError("prepare_campaign", userId, error);
          return toolError(
            "Error: could not save the campaign. Try again with the same request_key: a write that already went through is not repeated.",
          );
        }
      },
    );
  },
};

export const readCampaign: CampaignTool = {
  name: "read_campaign",
  action: "read",
  register(server, { postgres, userId }) {
    server.registerTool(
      "read_campaign",
      {
        title: "Read Campaign",
        description:
          "Read a campaign: its status, current version, owner, steps, people, exact messages, approval decisions, and who prepared it.",
        inputSchema: readSchema,
        annotations: { readOnlyHint: true },
      },
      async ({ campaign_id }) => {
        // eslint-disable-next-line no-console
        console.log(
          `[MCP read_campaign] user=${userId} campaign=${campaign_id}`,
        );
        try {
          return toolAnswer(
            await postgres.transaction(
              (query) => readOne<CampaignView>(query, VIEW_SQL, campaign_id),
              { readOnly: true },
            ),
          );
        } catch (error) {
          const refusal = refusalOf(error);
          if (refusal) return toolError(`Error: ${refusal}`);
          logToolError("read_campaign", userId, error);
          return toolError("Error: could not read the campaign. Try again.");
        }
      },
    );
  },
};
