import type { McpServer } from "npm:@modelcontextprotocol/server@2.3.1";
import { z } from "npm:zod@^4.3.6";
import {
  BULK_MAIL_WORDING,
  findTextReasons,
  hasVisibleText,
} from "../../_shared/salesPrivacy.ts";
import { RefusedRequest, refusalOf } from "../crmCommands.ts";
import type { CrmTool } from "../registry.ts";
import type { RlsPostgres, SqlQuery } from "../rlsPostgres.ts";
import { logToolError, toolAnswer, toolError } from "../toolErrors.ts";
import { recordId } from "./findProspects.ts";
import { writeOnce } from "./manageOpportunity.ts";
import { channelSchema, requestKey } from "./saveProspect.ts";

const MAX_RECIPIENTS = 100;
const MAX_ADDRESS_LENGTH = 320;
const MAX_SUBJECT_LENGTH = 200;
const MAX_EMAIL_BODY_LENGTH = 4000;
const MAX_TEXT_BODY_LENGTH = 1000;

const NOT_FOUND =
  "The draft or revision was not found, or you cannot access it.";

type OutreachChannel = "email" | "text";
type Restriction =
  "contact_restricted" | "channel_restricted" | "channel_unreachable";

interface Approval {
  state: "pending" | "approved" | "rejected";
  revision_id: number;
  content_hash: string;
  is_current: boolean;
  is_approved_current: boolean;
  decision_id: number | null;
  decided_at: string | null;
  decider_user_id: string | null;
  reason: string | null;
}

interface RecipientRestrictions {
  provider_id: number;
  restrictions: Restriction[];
  contact_restriction_codes: string[];
}

interface DraftRecipient extends RecipientRestrictions {
  channel_scope: "direct" | "shared";
  organization_id: number | null;
  recipient_address: string;
  subject: string | null;
  body: string;
  deal_id: number | null;
  eligible: boolean;
}

interface RevisionFacts {
  draft_id: number;
  channel: OutreachChannel;
  revision_id: number;
  revision_number: number;
  parent_revision_id: number | null;
  current_revision_id: number;
  content_hash: string;
  recipient_count: number;
  approval: Approval;
  has_restrictions: boolean;
}

export interface OutreachDraft extends RevisionFacts {
  prepared_at: string;
  prepared_by: {
    actor_type: "human" | "agent" | "system";
    actor_id: string;
    actor_sales_id: number | null;
  };
  recipients: DraftRecipient[];
}

export interface PreparedOutreach extends RevisionFacts {
  recipient_restrictions: RecipientRestrictions[];
  replayed: boolean;
}

const recipientSchema = z
  .strictObject({
    provider_id: recordId.describe("CRM id of the provider (contact)"),
    channel_scope: z
      .enum(["direct", "shared"])
      .default("direct")
      .describe(
        "direct for the provider's own address, shared for a practice address",
      ),
    organization_id: recordId
      .optional()
      .describe(
        "CRM id of the organization (company) that owns the shared address. Required for shared only",
      ),
    recipient_address: z
      .string()
      .trim()
      .min(1)
      .max(MAX_ADDRESS_LENGTH)
      .describe("One email address, or one phone number for a text draft"),
    subject: z
      .string()
      .max(MAX_SUBJECT_LENGTH)
      .regex(/^[^\r\n]*$/, "Provide a subject on one line")
      .optional()
      .describe("Required for email, refused for text"),
    body: z
      .string()
      .max(MAX_EMAIL_BODY_LENGTH)
      .describe(
        `Exact message for this provider. A text holds at most ${MAX_TEXT_BODY_LENGTH} characters`,
      ),
    deal_id: recordId
      .optional()
      .describe("CRM id of the deal the message is about"),
  })
  .refine(
    ({ channel_scope, organization_id }) =>
      (channel_scope === "shared") === (organization_id !== undefined),
    {
      path: ["organization_id"],
      message:
        "Provide organization_id with channel_scope shared, and only then",
    },
  );

const recipientsSchema = z
  .array(recipientSchema)
  .min(1)
  .max(MAX_RECIPIENTS)
  .refine(
    (recipients) =>
      new Set(recipients.map(({ provider_id }) => provider_id)).size ===
      recipients.length,
    "Name each provider once",
  )
  .describe(
    "The complete, exact recipient list: one entry for an individual draft, several for a batch",
  );

const draftId = recordId.describe("Stable id of the draft");

const createSchema = z.strictObject({
  type: z.literal("create_draft"),
  channel: z.enum(["email", "text"]).default("email"),
  recipients: recipientsSchema,
});

const reviseSchema = z.strictObject({
  type: z.literal("revise_draft"),
  draft_id: draftId,
  expected_revision_id: recordId.describe(
    "current_revision_id of the draft when you last read it",
  ),
  recipients: recipientsSchema,
});

const prepareSchema = z.strictObject({
  request_key: requestKey.describe(
    "Unique key you choose for this operation. Send the same key and the same input to retry it safely",
  ),
  operation: z.discriminatedUnion("type", [createSchema, reviseSchema]),
});

const readSchema = z.strictObject({
  draft_id: draftId,
  revision_id: recordId
    .optional()
    .describe("An earlier revision to read. Leave out for the current one"),
});

type RecipientInput = z.infer<typeof recipientSchema>;
type Operation = z.infer<typeof prepareSchema>["operation"];

const storedRecipient = ({
  provider_id,
  organization_id,
  ...message
}: RecipientInput) => ({
  ...message,
  contact_id: provider_id,
  company_id: organization_id,
});

// A draft may offer to unsubscribe, so only quoted mail is unrelated content here.
const draftReasons = (text: string): string[] =>
  findTextReasons(text, (pattern) => pattern !== BULK_MAIL_WORDING).map(
    (reason) =>
      reason === "unrelated_content"
        ? "quoted mail"
        : reason.replaceAll("_", " "),
  );

function recipientProblem(
  channel: OutreachChannel,
  { recipient_address, subject, body }: RecipientInput,
): string | undefined {
  const isEmail = channel === "email";
  const address = channelSchema.safeParse({
    kind: isEmail ? "email" : "phone",
    value: recipient_address,
  });
  if (!address.success) {
    return `recipient_address must be one ${isEmail ? "email address" : "phone number"}`;
  }
  if (isEmail !== (subject !== undefined)) {
    return isEmail ? "an email needs a subject" : "a text takes no subject";
  }
  if (!isEmail && body.length > MAX_TEXT_BODY_LENGTH) {
    return `a text body holds at most ${MAX_TEXT_BODY_LENGTH} characters`;
  }
  const texts = subject === undefined ? [body] : [subject, body];
  if (!texts.every(hasVisibleText)) {
    return "subject and body must have visible text";
  }
  const reasons = [...new Set(texts.flatMap(draftReasons))];
  return reasons.length > 0 ? `remove the ${reasons.join(", ")}` : undefined;
}

function checkRecipients(
  channel: OutreachChannel,
  recipients: RecipientInput[],
) {
  for (const recipient of recipients) {
    const problem = recipientProblem(channel, recipient);
    if (problem) {
      throw new RefusedRequest(
        `Recipient with provider_id ${recipient.provider_id}: ${problem}.`,
      );
    }
  }
}

async function assertVisibleRecipients(
  query: SqlQuery,
  recipients: RecipientInput[],
) {
  const targets = [
    ["provider", "contacts", recipients.map((entry) => entry.provider_id)],
    [
      "organization",
      "companies",
      recipients.map((entry) => entry.organization_id),
    ],
    ["deal", "deals", recipients.map((entry) => entry.deal_id)],
  ] as const;
  for (const [type, table, optionalIds] of targets) {
    const ids = optionalIds.filter((id) => id !== undefined);
    const rows = (await query(
      `select wanted.id from unnest($1::bigint[]) as wanted(id)
       where not exists (select 1 from public.${table} as target where target.id = wanted.id)
       order by wanted.id limit 1`,
      [ids],
    )) as { id: number }[];
    if (rows.length > 0) {
      throw new RefusedRequest(
        `${type} ${rows[0].id} was not found, or you cannot access it.`,
      );
    }
  }
}

async function channelOf(
  query: SqlQuery,
  operation: Operation,
): Promise<OutreachChannel> {
  if (operation.type === "create_draft") return operation.channel;
  const [draft] = (await query(
    "select channel from public.crm_outreach_drafts where id = $1",
    [operation.draft_id],
  )) as { channel: OutreachChannel }[];
  if (!draft) throw new RefusedRequest(NOT_FOUND);
  return draft.channel;
}

async function writeRevision(
  query: SqlQuery,
  operation: Operation,
): Promise<{ id: number; replayed: boolean }> {
  const channel = await channelOf(query, operation);
  checkRecipients(channel, operation.recipients);
  await assertVisibleRecipients(query, operation.recipients);
  const recipients = operation.recipients.map(storedRecipient);
  const [written] = (await (operation.type === "create_draft"
    ? query("select revision_id from public.create_outreach_draft($1::jsonb)", [
        JSON.stringify({ channel, recipients }),
      ])
    : query(
        "select revision_id from public.revise_outreach_draft($1, $2, $3::jsonb)",
        [
          operation.draft_id,
          operation.expected_revision_id,
          JSON.stringify(recipients),
        ],
      ))) as { revision_id: number }[];
  return { id: written.revision_id, replayed: false };
}

const utc = (column: string) =>
  `to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

const REVISION_SQL = `
  select
    draft.id as draft_id, draft.channel, draft.current_revision_id,
    revision.id as revision_id, revision.revision_number, revision.parent_revision_id,
    revision.content_hash, revision.recipient_count,
    ${utc("revision.prepared_at")} as prepared_at,
    revision.actor_type, revision.actor_id, revision.actor_sales_id,
    coalesce(decision.decision, 'pending') as state,
    current_state.draft_id is not null as is_current,
    coalesce(current_state.is_approved, false) as is_approved_current,
    decision.id as decision_id, ${utc("decision.decided_at")} as decided_at,
    decision.decider_user_id, decision.reason
  from public.crm_outreach_draft_revisions as revision
  join public.crm_outreach_drafts as draft on draft.id = revision.draft_id
  left join public.crm_outreach_approval_decisions as decision on decision.revision_id = revision.id
  left join public.crm_outreach_approval_state as current_state
    on current_state.draft_id = draft.id and current_state.current_revision_id = revision.id`;

const RECIPIENTS_SQL = `
  select
    recipient.contact_id as provider_id, recipient.channel_scope,
    recipient.company_id as organization_id, recipient.recipient_address,
    recipient.subject, recipient.body, recipient.deal_id,
    array(
      select distinct restriction.reason_code
      from public.contact_restrictions as restriction
      where restriction.contact_id = recipient.contact_id
      order by restriction.reason_code
    ) as contact_restriction_codes,
    crm_private.is_restricted_channel($2::text, recipient.recipient_address) as is_channel_restricted,
    exists (
      select 1
      from public.contact_reachable_channels as reachable
      where reachable.contact_id = recipient.contact_id
        and reachable.scope = recipient.channel_scope
        and reachable.company_id is not distinct from recipient.company_id
        and reachable.kind = $2::text
        and crm_private.channel_key(reachable.kind, reachable.value) = recipient.channel_key
    ) as is_reachable
  from public.crm_outreach_draft_recipients as recipient
  where recipient.revision_id = $1
  order by recipient.contact_id`;

type RevisionRow = Omit<RevisionFacts, "approval" | "has_restrictions"> &
  OutreachDraft["prepared_by"] &
  Omit<Approval, "revision_id" | "content_hash"> & { prepared_at: string };

type RecipientRow = Omit<DraftRecipient, "eligible" | "restrictions"> & {
  is_channel_restricted: boolean;
  is_reachable: boolean;
};

function toRecipient({
  is_channel_restricted,
  is_reachable,
  ...recipient
}: RecipientRow): DraftRecipient {
  const restrictions: Restriction[] = [
    ...(recipient.contact_restriction_codes.length > 0
      ? (["contact_restricted"] as const)
      : []),
    ...(is_channel_restricted ? (["channel_restricted"] as const) : []),
    ...(is_reachable ? [] : (["channel_unreachable"] as const)),
  ];
  return { ...recipient, eligible: restrictions.length === 0, restrictions };
}

async function describeRevision(
  query: SqlQuery,
  row: RevisionRow | undefined,
): Promise<{
  facts: RevisionFacts;
  preparation: Pick<OutreachDraft, "prepared_at" | "prepared_by">;
  recipients: DraftRecipient[];
}> {
  if (!row) throw new RefusedRequest(NOT_FOUND);
  const {
    state,
    is_current,
    is_approved_current,
    decision_id,
    decided_at,
    decider_user_id,
    reason,
    prepared_at,
    actor_type,
    actor_id,
    actor_sales_id,
    ...revision
  } = row;
  const { revision_id, content_hash, channel } = revision;
  const recipientRows = (await query(RECIPIENTS_SQL, [
    revision_id,
    channel === "email" ? "email" : "phone",
  ])) as RecipientRow[];
  const recipients = recipientRows.map(toRecipient);
  return {
    facts: {
      ...revision,
      approval: {
        state,
        revision_id,
        content_hash,
        is_current,
        is_approved_current,
        decision_id,
        decided_at,
        decider_user_id,
        reason,
      },
      has_restrictions: recipients.some(({ eligible }) => !eligible),
    },
    preparation: {
      prepared_at,
      prepared_by: { actor_type, actor_id, actor_sales_id },
    },
    recipients,
  };
}

async function readDraft(
  query: SqlQuery,
  { draft_id, revision_id }: z.infer<typeof readSchema>,
): Promise<OutreachDraft> {
  const [row] = (await query(
    `${REVISION_SQL}
     where draft.id = $1 and revision.id = coalesce($2::bigint, draft.current_revision_id)`,
    [draft_id, revision_id ?? null],
  )) as RevisionRow[];
  const { facts, preparation, recipients } = await describeRevision(query, row);
  return { ...facts, ...preparation, recipients };
}

async function prepare(
  query: SqlQuery,
  key: string,
  operation: Operation,
): Promise<PreparedOutreach> {
  const { type, ...payload } = operation;
  const { id, replayed } = await writeOnce(
    query,
    { operation: type, key, payload },
    "crm_outreach_draft_revisions",
    () => writeRevision(query, operation),
  );
  const [row] = (await query(`${REVISION_SQL} where revision.id = $1`, [
    id,
  ])) as RevisionRow[];
  const { facts, recipients } = await describeRevision(query, row);
  return {
    ...facts,
    recipient_restrictions: recipients
      .filter(({ eligible }) => !eligible)
      .map(({ provider_id, restrictions, contact_restriction_codes }) => ({
        provider_id,
        restrictions,
        contact_restriction_codes,
      })),
    replayed,
  };
}

const RESTRICTIONS_HELP = `Restrictions are live and never block a draft, but nobody may contact a restricted recipient:
- contact_restricted: the provider must not be contacted. contact_restriction_codes tells why.
- channel_restricted: the address belongs to someone who must not be contacted.
- channel_unreachable: the address is retired, or not on file for this provider and scope.`;

export const prepareOutreach: CrmTool<
  McpServer,
  { postgres: RlsPostgres; userId: string }
> = {
  name: "prepare_outreach",
  action: "edit",
  register(server, { postgres, userId }) {
    server.registerTool(
      "prepare_outreach",
      {
        title: "Prepare Outreach",
        description: `Prepare an email or text draft for one provider or an exact batch. It never sends or approves anything: a designated human approver decides in the CRM. Each call saves everything or nothing.

- create_draft opens a draft with its first revision.
- revise_draft replaces the whole recipient list and content with a new revision. Every new revision is pending, even when it restores content that was approved before.

Returns the stable draft_id, the revision_id and content_hash of this exact version, and its approval state. When replayed is true, an earlier call with this request_key already saved that revision and nothing was written again.

${RESTRICTIONS_HELP}

Never include patient or dispute details, raw mail, quoted threads or attachments.`,
        inputSchema: prepareSchema,
        annotations: { destructiveHint: false, idempotentHint: true },
      },
      async ({ request_key, operation }) => {
        // eslint-disable-next-line no-console
        console.log(
          `[MCP prepare_outreach] user=${userId} operation=${operation.type} recipients=${operation.recipients.length}`,
        );
        try {
          return toolAnswer(
            await postgres.transaction((query) =>
              prepare(query, request_key, operation),
            ),
          );
        } catch (error) {
          const refusal = refusalOf(error);
          if (refusal) {
            return toolError(`Error: nothing was written. ${refusal}`);
          }
          logToolError("prepare_outreach", userId, error);
          return toolError(
            "Error: could not save the draft. Try again with the same request_key: a write that already went through is not repeated.",
          );
        }
      },
    );
  },
};

export const readOutreachDraft: CrmTool<
  McpServer,
  { postgres: RlsPostgres; userId: string }
> = {
  name: "read_outreach_draft",
  action: "read",
  register(server, { postgres, userId }) {
    server.registerTool(
      "read_outreach_draft",
      {
        title: "Read Outreach Draft",
        description: `Read the exact recipients and content of one draft revision, who prepared it, and its approval state: pending, approved or rejected, with the reason if one was given.

An approval covers one revision only. is_approved_current is true only when the revision you read is approved and still the current one.

${RESTRICTIONS_HELP}`,
        inputSchema: readSchema,
        annotations: { readOnlyHint: true },
      },
      async (input) => {
        // eslint-disable-next-line no-console
        console.log(
          `[MCP read_outreach_draft] user=${userId} draft=${input.draft_id}`,
        );
        try {
          return toolAnswer(
            await postgres.transaction((query) => readDraft(query, input), {
              readOnly: true,
            }),
          );
        } catch (error) {
          const refusal = refusalOf(error);
          if (refusal) return toolError(`Error: ${refusal}`);
          logToolError("read_outreach_draft", userId, error);
          return toolError("Error: could not read the draft. Try again.");
        }
      },
    );
  },
};
