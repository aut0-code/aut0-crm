// Drives one complete sales workflow through the CRM's MCP tools with the
// standard MCP client, then reads the saved records back without MCP.
//
//   node scripts/mcp/acceptance.ts
//   node scripts/mcp/acceptance.ts --without <retry-key|read-scope|approver-check>
//
// --without removes one invariant in memory, as a negative control: the run must
// then fail. Everything is synthetic and stays in this process. See
// docs/mcp-client.md.
//
// Prints JSON evidence. Exit codes:
//   0  every check passed
//   1  a check failed or a call was refused: failed_checks says which
//   2  bad usage
//   3  the run could not start or broke off

import { execFileSync } from "node:child_process";
import type { PGlite } from "@electric-sql/pglite";
import { createTestDatabase } from "../../supabase/functions/mcp/testDatabase.ts";
import {
  APPROVER,
  CLAUDE,
  CONTROLS,
  FIRST_DOCTOR,
  FIXTURE,
  GROK,
  OFFICE,
  SECOND_DOCTOR,
} from "./fixture.ts";
import { claimsOf, startLocalServer } from "./localServer.ts";
import {
  check,
  checks,
  connect,
  type Fetch,
  type McpClient,
  RefusedCall,
  type Row,
  transcript,
} from "./testClient.ts";

const READ_TOOLS = [
  "display_task_list",
  "find_prospects",
  "list_tasks",
  "preview_campaign_audience",
  "read_campaign",
  "read_outreach_draft",
  "read_timeline",
];
const EDIT_TOOLS = [
  "complete_task",
  "log_activity",
  "manage_opportunity",
  "prepare_campaign",
  "prepare_outreach",
  "save_prospect",
];

const COUNTS_SQL = `select
  (select count(*) from public.companies) as organizations,
  (select count(*) from public.contacts) as providers,
  (select count(*) from public.deals) as deals,
  (select count(*) from public.crm_activity_events) as activities,
  (select count(*) from public.crm_activity_events where interest is not null) as interest_activities,
  (select count(*) from public.tasks) as follow_ups,
  (select count(*) from public.crm_outreach_drafts) as drafts,
  (select count(*) from public.crm_outreach_draft_revisions) as draft_revisions,
  (select count(*) from public.crm_outreach_approval_decisions) as decisions,
  (select count(*) from public.crm_delivery_attempts) as delivery_attempts`;

async function findProvider(client: McpClient, label: string, email: string) {
  const { ambiguous, candidates } = await client.call(
    "find_prospects",
    { email },
    ["ambiguous"],
    `find_prospects by ${label} email`,
  );
  const found = candidates as { type: string; id: number }[];
  check(
    `${client.family}: the ${label} email identifies one provider`,
    { ambiguous, types: found.map(({ type }) => type) },
    { ambiguous: false, types: ["provider"] },
  );
  return found[0].id;
}

async function runWorkflow(grok: McpClient) {
  const office = await grok.call(
    "find_prospects",
    { email: OFFICE },
    ["ambiguous"],
    "find_prospects by office email",
  );
  check("a shared office email never picks a doctor", office.ambiguous, true);
  const first = await findProvider(grok, "first doctor", FIRST_DOCTOR);
  const second = await findProvider(grok, "second doctor", SECOND_DOCTOR);

  const opportunityFields = ["deal_id", "event_id", "stage", "replayed"];
  const interest = (request_key: string, provider_id: number) => ({
    request_key,
    operation: {
      type: "log_interest",
      provider_id,
      interest: "expressed",
      channel: "text",
      direction: "inbound",
      occurred_at: "2026-01-05T09:00:00Z",
      summary: "Asked about an agreement",
    },
  });
  const manage = (input: Row, label: string) =>
    grok.call("manage_opportunity", input, opportunityFields, label);

  const firstInterest = interest("acceptance-interest-1", first);
  const opened = await manage(firstInterest, "log_interest");
  const retried = await manage(firstInterest, "log_interest retry");
  check("a repeated interest returns the first deal and event", retried, {
    ...opened,
    replayed: true,
  });
  const joining = await manage(
    interest("acceptance-interest-2", second),
    "log_interest for the second doctor",
  );
  const shared = await manage(
    {
      request_key: "acceptance-link",
      operation: {
        type: "link_participant",
        deal_id: opened.deal_id,
        provider_id: second,
        from_deal_id: joining.deal_id,
      },
    },
    "link_participant",
  );
  check("the shared agreement keeps the first deal", shared, {
    deal_id: opened.deal_id,
    event_id: null,
    stage: "initial",
    replayed: false,
  });

  const call = await grok.call(
    "log_activity",
    {
      request_key: "acceptance-call",
      channel: "call",
      direction: "outbound",
      occurred_at: "2026-01-06T15:00:00Z",
      summary: "Discussed the shared agreement",
      provider_id: first,
      deal_id: opened.deal_id,
      follow_up: {
        text: "Send the agreement outline",
        due_date: "2030-01-08T15:00:00Z",
        type: "email",
      },
    },
    ["event_id", "task_id", "replayed"],
    "log_activity call with follow_up",
  );
  const draft = await grok.call(
    "prepare_outreach",
    {
      request_key: "acceptance-draft",
      operation: {
        type: "create_draft",
        recipients: [
          {
            provider_id: first,
            recipient_address: FIRST_DOCTOR,
            subject: "Agreement outline",
            body: "May we send you the agreement outline?",
            deal_id: opened.deal_id,
          },
        ],
      },
    },
    ["draft_id", "revision_id", "content_hash", "has_restrictions", "replayed"],
  );
  return {
    first,
    second,
    deal: opened.deal_id as number,
    events: [opened.event_id, joining.event_id, call.event_id] as number[],
    task: call.task_id as number,
    draft: draft.draft_id as number,
    revision: draft.revision_id as number,
    hash: draft.content_hash as string,
  };
}

type Records = Awaited<ReturnType<typeof runWorkflow>>;

const readDraft = (client: McpClient, { draft }: Records) =>
  client.call("read_outreach_draft", { draft_id: draft }, [
    "draft_id",
    "revision_id",
    "content_hash",
  ]);

async function checkSecondClient(claude: McpClient, records: Records) {
  const first = await findProvider(claude, "first doctor", FIRST_DOCTOR);
  const timeline = await claude.call(
    "read_timeline",
    { deal_id: records.deal },
    ["has_more"],
  );
  const { tasks } = await claude.call("list_tasks", {}, []);
  const draft = await readDraft(claude, records);
  const idsOf = (rows: unknown) =>
    (rows as { id: number }[]).map(({ id }) => id).sort((a, b) => a - b);

  check(
    "the second client sees the same ids",
    {
      first,
      events: idsOf(timeline.entries),
      tasks: idsOf(tasks),
      draft: [draft.draft_id, draft.revision_id, draft.content_hash],
    },
    {
      first: records.first,
      events: records.events,
      tasks: [records.task],
      draft: [records.draft, records.revision, records.hash],
    },
  );
}

async function decide(
  database: PGlite,
  userId: string,
  { draft, revision, hash }: Records,
): Promise<string> {
  const claims = JSON.stringify(await claimsOf(userId));
  try {
    return await database.transaction(async (transaction) => {
      await transaction.query(
        "select set_config('request.jwt.claims', $1, true)",
        [claims],
      );
      await transaction.exec("set local role authenticated");
      const { rows } = await transaction.query<{ decision: string }>(
        "select decision from public.decide_outreach_draft($1, $2, $3, 'approved')",
        [draft, revision, hash],
      );
      return rows[0].decision;
    });
  } catch (error) {
    return (error as { hint?: string }).hint ?? String(error);
  }
}

async function checkNoApproval(
  database: PGlite,
  client: McpClient,
  records: Records,
  authorityTools: readonly string[],
) {
  const { family, userId } = client;
  const answered: string[] = [];
  for (const tool of authorityTools) {
    const { isError, text } = await client.attempt(tool, {
      draft_id: records.draft,
      revision_id: records.revision,
      decision: "approved",
    });
    if (!isError || !text.includes("not found")) answered.push(tool);
  }
  check(
    `${family}: no MCP tool can approve, start, send or change sending`,
    answered,
    [],
  );

  const outcome = await decide(database, userId, records);
  transcript.push({
    client: family,
    request: "approve in the database",
    outcome,
  });
  check(
    `${family}: the database refuses its approval`,
    outcome,
    "crm_approval_forbidden",
  );
}

// A physical copy holds committed data only, and neither MCP nor RLS filters it.
async function readBack(database: PGlite) {
  const copy = await database.clone();
  try {
    const rowsOf = async (sql: string) => (await copy.query<Row>(sql)).rows;
    const [counts] = await rowsOf(COUNTS_SQL);
    return {
      counts,
      deals: await rowsOf(
        "select id, stage, contact_ids, company_id from public.deals order by id",
      ),
      activities: await rowsOf(
        `select id, channel, contact_id, deal_id, actor_type, actor_id
         from public.crm_activity_events order by id`,
      ),
      follow_ups: await rowsOf(
        "select id, contact_id, deal_id, done_date from public.tasks order by id",
      ),
      drafts: await rowsOf(
        `select revision.draft_id, revision.id as revision_id, revision.content_hash,
           recipient.contact_id, recipient.deal_id
         from public.crm_outreach_draft_revisions as revision
         join public.crm_outreach_draft_recipients as recipient on recipient.revision_id = revision.id`,
      ),
    };
  } finally {
    await copy.close();
  }
}

function checkReadBack(
  { counts, ...rows }: Awaited<ReturnType<typeof readBack>>,
  { first, second, deal, events, task, draft, revision, hash }: Records,
) {
  check("the saved counts are exact", counts, {
    organizations: 3,
    providers: 3,
    deals: 1,
    activities: 3,
    interest_activities: 2,
    follow_ups: 1,
    drafts: 1,
    draft_revisions: 1,
    decisions: 0,
    delivery_attempts: 0,
  });
  const byGrok = { deal_id: deal, actor_type: "agent", actor_id: GROK };
  check("the saved records match the answers", rows, {
    deals: [
      {
        id: deal,
        stage: "initial",
        contact_ids: [first, second],
        company_id: 902,
      },
    ],
    activities: [
      { id: events[0], channel: "text", contact_id: first, ...byGrok },
      { id: events[1], channel: "text", contact_id: second, ...byGrok },
      { id: events[2], channel: "call", contact_id: first, ...byGrok },
    ],
    follow_ups: [
      { id: task, contact_id: first, deal_id: deal, done_date: null },
    ],
    drafts: [
      {
        draft_id: draft,
        revision_id: revision,
        content_hash: hash,
        contact_id: first,
        deal_id: deal,
      },
    ],
  });
}

async function runAcceptance(database: PGlite, serve: Fetch, evidence: Row) {
  const {
    CATALOG_VERSION,
    FORBIDDEN_CAMPAIGN_TOOL_NAMES,
    FORBIDDEN_OUTREACH_TOOL_NAMES,
    GENERIC_SQL_TOOL_NAMES,
    SERVER_NAME,
  } = await import("../../supabase/functions/mcp/registry.ts");
  const grok = await connect("grok", GROK, serve);
  const claude = await connect("claude", CLAUDE, serve);
  evidence.server = grok.server();
  check("the server names its catalog version", grok.server(), {
    name: SERVER_NAME,
    version: CATALOG_VERSION,
  });

  const grokTools = await grok.toolNames();
  check(
    "grok: crm:read and crm:edit offer the full catalog",
    grokTools,
    [...READ_TOOLS, ...EDIT_TOOLS].sort(),
  );
  check(
    "no tool takes SQL",
    grokTools.filter((name) => GENERIC_SQL_TOOL_NAMES.includes(name)),
    [],
  );
  check(
    "claude: crm:read offers the read tools only",
    await claude.toolNames(),
    READ_TOOLS,
  );

  const records = await runWorkflow(grok);
  await checkSecondClient(claude, records);
  for (const client of [grok, claude]) {
    await checkNoApproval(database, client, records, [
      ...FORBIDDEN_OUTREACH_TOOL_NAMES,
      ...FORBIDDEN_CAMPAIGN_TOOL_NAMES,
    ]);
  }

  const saved = await readBack(database);
  evidence.read_back = saved;
  checkReadBack(saved, records);

  check(
    "a designated human approver can approve the same revision",
    await decide(database, APPROVER, records),
    "approved",
  );
  const { approval } = await readDraft(claude, records);
  check(
    "the second client reads the human approval",
    (approval as Row).is_approved_current,
    true,
  );
  const { counts } = await readBack(database);
  check(
    "approval sends nothing",
    [counts.decisions, counts.delivery_attempts],
    [1, 0],
  );
}

function revisionOf() {
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: import.meta.dirname,
      encoding: "utf8",
    }).trim();
  const isDirty = git("status", "--porcelain") !== "";
  return `${git("rev-parse", "HEAD")}${isDirty ? "-dirty" : ""}`;
}

async function main(args: string[]): Promise<number> {
  const [flag, name] = args;
  const control = CONTROLS[name];
  if (
    args.length > 0 &&
    !(args.length === 2 && flag === "--without" && control)
  ) {
    console.error(
      `Usage: node scripts/mcp/acceptance.ts [--without ${Object.keys(CONTROLS).join("|")}]`,
    );
    return 2;
  }

  const evidence: Row = {
    revision: revisionOf(),
    removed_invariant: name ?? null,
    clients: "simulated",
    actual_grok_sign_off: "not covered by this run",
  };
  // The tools log each call. Only the evidence belongs on stdout.
  // eslint-disable-next-line no-console
  console.log = () => {};
  const database = await createTestDatabase();
  try {
    await database.exec(FIXTURE);
    if (control && "sql" in control) await database.exec(control.sql);
    const edit = control && "file" in control ? control : undefined;
    const serve = await startLocalServer(database, edit);
    await runAcceptance(database, serve, evidence);
  } catch (error) {
    if (!(error instanceof RefusedCall)) throw error;
    console.error(error.message);
  } finally {
    await database.close();
  }
  const hasFailed = checks.failed.length > 0;
  const report = {
    result: hasFailed ? "FAIL" : "PASS",
    ...evidence,
    failed_checks: checks.failed,
    passed_checks: checks.passed,
    transcript,
  };
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  return hasFailed ? 1 : 0;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  console.error(error);
  process.exitCode = 3;
}
