import type { McpServer } from "npm:@modelcontextprotocol/server@2.3.1";
import { z } from "npm:zod@^4.3.6";
import {
  findKeyReasons,
  findTextReasons,
  type ReasonCode,
} from "../../_shared/salesPrivacy.ts";
import { revisionsSql } from "../prospectRevision.ts";
import type { CrmTool } from "../registry.ts";
import type { RlsPostgres, SqlQuery } from "../rlsPostgres.ts";
import { logToolError, toolError } from "../toolErrors.ts";
import {
  emailAddress,
  phoneNumber,
  recordId,
  type ProspectType,
} from "./findProspects.ts";

const OPERATION = "save_prospect";

const MAX_LINKS = 50;
const MAX_NAME_LENGTH = 200;
const MAX_EMAIL_LENGTH = 254;
const MAX_PHONE_LENGTH = 40;
const MAX_PROFILE_LENGTH = 500;
const MAX_FLAG_NAME_LENGTH = 63;

export interface SavedProspect {
  type: ProspectType;
  id: number;
  revision: string | null;
  replayed: boolean;
}

const shortText = z.string().trim().min(1).max(MAX_NAME_LENGTH);

export const requestKey = z
  .string()
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$/,
    "Provide 1 to 128 letters, digits or . _ : @ / -, starting with a letter or digit",
  );

const describeReasons = (reasons: ReasonCode[]) =>
  `Remove the ${reasons.join(", ").replaceAll("_", " ")}: research holds sales facts only`;

const accountSchema = z.strictObject({
  organization_id: recordId.describe("CRM id of an existing organization"),
  role: shortText.describe("Role of the provider there, such as owner"),
});

export const channelSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("email"),
    value: emailAddress.max(MAX_EMAIL_LENGTH),
  }),
  z.strictObject({
    kind: z.literal("phone"),
    value: phoneNumber
      .max(MAX_PHONE_LENGTH)
      .regex(/^[\d\s()+.-]+$/, "Provide only the phone number"),
  }),
]);

const researchSchema = z.strictObject({
  sales_profile: z
    .string()
    .trim()
    .max(MAX_PROFILE_LENGTH)
    .superRefine((text, context) => {
      const reasons = findTextReasons(text);
      if (reasons.length > 0) {
        context.addIssue({ code: "custom", message: describeReasons(reasons) });
      }
    })
    .optional()
    .describe("Short sales profile. An empty text blanks it"),
  in_working_cohort: z
    .boolean()
    .optional()
    .describe("Whether sales is working this provider now"),
  relationship_flags: z
    .record(
      z
        .string()
        .max(MAX_FLAG_NAME_LENGTH)
        .regex(/^[a-z]+(_[a-z]+)*$/, "Name flags in snake_case"),
      z.boolean().nullable(),
    )
    .superRefine((flags, context) => {
      const reasons = Object.keys(flags).flatMap(findKeyReasons);
      if (reasons.length > 0) {
        context.addIssue({ code: "custom", message: describeReasons(reasons) });
      }
    })
    .optional()
    .describe(
      "Flags such as known_client. null means unknown, which differs from false. Flags you leave out stay unchanged",
    ),
});

const PROVIDER_FIELDS = [
  "first_name",
  "last_name",
  "title",
  "accounts",
  "channels",
  "research",
] as const;
const ORGANIZATION_FIELDS = ["name", "channels"] as const;

const EDITABLE_FIELDS = {
  provider: PROVIDER_FIELDS,
  organization: ORGANIZATION_FIELDS,
} satisfies Record<ProspectType, readonly string[]>;

const REQUIRED_NAME = {
  provider: "first_name",
  organization: "name",
} as const satisfies Record<ProspectType, string>;

const ALL_FIELDS = [
  ...new Set([...PROVIDER_FIELDS, ...ORGANIZATION_FIELDS]),
] as const;

const inputSchema = z
  .strictObject({
    request_key: requestKey.describe(
      "Unique key you choose for this save. Send the same key and the same input to retry it safely",
    ),
    type: z
      .enum(["provider", "organization"])
      .describe("provider is a contact, organization is a company"),
    id: recordId
      .optional()
      .describe("CRM id of the record to update. Leave out to create one"),
    revision: z
      .string()
      .regex(/^[0-9a-f]{32}$/, "Pass the revision you read unchanged")
      .optional()
      .describe(
        "revision from find_prospects or from your last save. Required with id",
      ),
    first_name: shortText.optional().describe("Provider only"),
    last_name: shortText.optional().describe("Provider only"),
    title: shortText.optional().describe("Provider only. Job title"),
    name: shortText.optional().describe("Organization only. Business name"),
    accounts: z
      .array(accountSchema)
      .min(1)
      .max(MAX_LINKS)
      .refine(
        (accounts) =>
          new Set(accounts.map(({ organization_id }) => organization_id))
            .size === accounts.length,
        "List each organization once",
      )
      .optional()
      .describe(
        "Provider only. Organizations to link, or to give a new role. Other links stay",
      ),
    channels: z
      .array(channelSchema)
      .min(1)
      .max(MAX_LINKS)
      .optional()
      .describe(
        "Channels to add: a provider's own, or the shared office channel of an organization. Other channels stay",
      ),
    research: researchSchema
      .optional()
      .describe("Provider only. Imported scores cannot be edited"),
  })
  .superRefine((input, context) => {
    const refuse = (field: string, message: string) =>
      context.addIssue({ code: "custom", path: [field], message });
    const editable: readonly string[] = EDITABLE_FIELDS[input.type];
    const given = ALL_FIELDS.filter((field) => input[field] !== undefined);
    const required = REQUIRED_NAME[input.type];

    for (const field of given) {
      if (!editable.includes(field)) {
        refuse(field, `${field} is not a field of type ${input.type}`);
      }
    }
    if (input.id === undefined) {
      if (input.revision !== undefined) {
        refuse("id", "Provide the id that the revision belongs to");
      }
      if (input[required] === undefined) {
        refuse(required, `Provide ${required} to create this type of record`);
      }
      return;
    }
    if (input.revision === undefined) {
      refuse("revision", "Provide the revision you read from find_prospects");
    }
    if (given.length === 0) {
      refuse("id", `Provide at least one of ${editable.join(", ")}`);
    }
  });

type SaveInput = z.infer<typeof inputSchema>;

class RefusedSave extends Error {}

const ENTITIES = {
  provider: { table: "contacts", owner: "contact_id" },
  organization: { table: "companies", owner: "company_id" },
} as const;

async function readRevision(
  query: SqlQuery,
  type: ProspectType,
  id: number,
): Promise<string> {
  const ids = "array[$1::bigint]";
  const none = "'{}'::bigint[]";
  const [{ revision }] = (await query(
    type === "provider" ? revisionsSql(ids, none) : revisionsSql(none, ids),
    [id],
  )) as { revision: string }[];
  return revision;
}

async function assertCurrent(
  query: SqlQuery,
  type: ProspectType,
  id: number,
  revision: string | undefined,
) {
  const rows = await query(
    `select id from public.${ENTITIES[type].table} where id = $1 for update`,
    [id],
  );
  if (rows.length === 0) {
    throw new RefusedSave(
      `${type} ${id} was not found, or you cannot access it. Look it up with find_prospects.`,
    );
  }
  if ((await readRevision(query, type, id)) !== revision) {
    throw new RefusedSave(
      `${type} ${id} changed after you read it. Look it up again with find_prospects, check that your edit still applies, then save it with the new revision.`,
    );
  }
}

async function createRecord(
  query: SqlQuery,
  input: SaveInput,
): Promise<number> {
  const [{ id }] = (await (input.type === "provider"
    ? query(
        `insert into public.contacts (first_name, last_name, title, first_seen, last_seen, tags)
         values ($1, $2, $3, now(), now(), '{}') returning id`,
        [input.first_name, input.last_name ?? null, input.title ?? null],
      )
    : query("insert into public.companies (name) values ($1) returning id", [
        input.name,
      ]))) as { id: number }[];
  return id;
}

// Runs even when only a linked table changes: those tables have no audit trigger.
async function updateRecord(query: SqlQuery, id: number, input: SaveInput) {
  if (input.type === "provider") {
    await query(
      `update public.contacts set
         first_name = coalesce($2, first_name),
         last_name = coalesce($3, last_name),
         title = coalesce($4, title)
       where id = $1`,
      [
        id,
        input.first_name ?? null,
        input.last_name ?? null,
        input.title ?? null,
      ],
    );
  } else {
    await query(
      "update public.companies set name = coalesce($2, name) where id = $1",
      [id, input.name ?? null],
    );
  }
}

async function linkAccounts(
  query: SqlQuery,
  contactId: number,
  accounts: NonNullable<SaveInput["accounts"]>,
) {
  const missing = (await query(
    `select organization_id
     from jsonb_to_recordset($1::jsonb) as account(organization_id bigint)
     where not exists (select 1 from public.companies where id = organization_id)`,
    [JSON.stringify(accounts)],
  )) as { organization_id: number }[];
  if (missing.length > 0) {
    const ids = missing.map(({ organization_id }) => organization_id);
    throw new RefusedSave(
      `organization ${ids.join(", ")} was not found, or you cannot access it. Look it up with find_prospects, or create it first.`,
    );
  }
  await query(
    `insert into public.contact_company_memberships (contact_id, company_id, role)
     select $1, organization_id, role
     from jsonb_to_recordset($2::jsonb) as account(organization_id bigint, role text)
     on conflict (contact_id, company_id) do update set role = excluded.role`,
    [contactId, JSON.stringify(accounts)],
  );
}

async function addChannels(
  query: SqlQuery,
  type: ProspectType,
  id: number,
  channels: NonNullable<SaveInput["channels"]>,
) {
  await query(
    `insert into public.contact_channels (${ENTITIES[type].owner}, kind, value)
     select $1, kind, value
     from jsonb_to_recordset($2::jsonb) as channel(kind text, value text)
     on conflict do nothing`,
    [id, JSON.stringify(channels)],
  );
}

async function editResearch(
  query: SqlQuery,
  contactId: number,
  research: NonNullable<SaveInput["research"]>,
) {
  await query(
    `insert into public.contact_research_edits as saved
       (contact_id, sales_profile, in_working_cohort, relationship_flags)
     values ($1, $2, $3, $4::jsonb)
     on conflict (contact_id) do update set
       sales_profile = coalesce(excluded.sales_profile, saved.sales_profile),
       in_working_cohort = coalesce(excluded.in_working_cohort, saved.in_working_cohort),
       relationship_flags = saved.relationship_flags || excluded.relationship_flags`,
    [
      contactId,
      research.sales_profile ?? null,
      research.in_working_cohort ?? null,
      JSON.stringify(research.relationship_flags ?? {}),
    ],
  );
}

async function writeProspect(
  query: SqlQuery,
  input: SaveInput,
): Promise<number> {
  const { type, accounts, channels, research } = input;
  if (input.id !== undefined) {
    await assertCurrent(query, type, input.id, input.revision);
    await updateRecord(query, input.id, input);
  }
  const id = input.id ?? (await createRecord(query, input));
  if (accounts) await linkAccounts(query, id, accounts);
  if (channels) await addChannels(query, type, id, channels);
  if (research) await editResearch(query, id, research);
  return id;
}

async function saveOnce(
  query: SqlQuery,
  input: SaveInput,
): Promise<SavedProspect> {
  const { request_key, ...payload } = input;
  const request = [OPERATION, request_key, JSON.stringify(payload)];
  // Before the revision check, so a retry succeeds even if the record changed since.
  const [claim] = (await query(
    `select replayed, result_entity_id
     from crm_private.claim_request_key($1, $2, crm_private.request_payload_hash($3::jsonb))`,
    request,
  )) as { replayed: boolean; result_entity_id: number }[];
  if (claim.replayed) {
    return {
      type: input.type,
      id: claim.result_entity_id,
      revision: null,
      replayed: true,
    };
  }

  const correlationId = crypto.randomUUID();
  await query("select set_config('crm.audit_correlation_id', $1, true)", [
    correlationId,
  ]);
  const id = await writeProspect(query, input);
  await query(
    `select crm_private.complete_request_key(
       $1, $2, crm_private.request_payload_hash($3::jsonb), $4, $5, $6
     )`,
    [...request, ENTITIES[input.type].table, id, correlationId],
  );
  return {
    type: input.type,
    id,
    revision: await readRevision(query, input.type, id),
    replayed: false,
  };
}

const isKeyConflict = (error: unknown) =>
  (error as { hint?: unknown } | null)?.hint === "crm_request_key_conflict";

export const saveProspect: CrmTool<
  McpServer,
  { postgres: RlsPostgres; userId: string }
> = {
  name: "save_prospect",
  action: "edit",
  register(server, { postgres, userId }) {
    server.registerTool(
      "save_prospect",
      {
        title: "Save Prospect",
        description: `Create or update one provider (contact) or organization (company). Look it up with find_prospects first, to avoid a duplicate and to get its revision.

To create a record, leave out id and revision. To update one, pass both. Send only the fields to change: the others stay as they are. The call saves everything or nothing.

Returns the stable id and the new revision. When replayed is true, an earlier call with this request_key already saved it, nothing was written again, and revision is null: look the record up before the next edit.

It cannot remove a link, a channel or a do-not-contact restriction, approve outreach, or change imported scores. Never include patient or dispute details.`,
        inputSchema,
        annotations: { destructiveHint: true, idempotentHint: true },
      },
      async (input) => {
        // eslint-disable-next-line no-console
        console.log(
          `[MCP save_prospect] user=${userId} type=${input.type} id=${input.id ?? "new"}`,
        );
        try {
          const saved = await postgres.transaction((query) =>
            saveOnce(query, input),
          );
          return {
            content: [{ type: "text" as const, text: JSON.stringify(saved) }],
            structuredContent: { ...saved },
          };
        } catch (error) {
          if (error instanceof RefusedSave) {
            return toolError(`Error: nothing was saved. ${error.message}`);
          }
          if (isKeyConflict(error)) {
            return toolError(
              "Error: nothing was saved. This request_key was already used with other input. Use a new request_key for a new save.",
            );
          }
          logToolError("save_prospect", userId, error);
          return toolError(
            "Error: could not save the prospect. Try again with the same request_key: a write that already went through is not repeated.",
          );
        }
      },
    );
  },
};
