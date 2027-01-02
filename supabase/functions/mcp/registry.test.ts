import { derivePrincipal, type Principal } from "../_shared/principal.ts";
import {
  CATALOG_VERSION,
  FORBIDDEN_CAMPAIGN_TOOL_NAMES,
  FORBIDDEN_OUTREACH_TOOL_NAMES,
  GENERIC_SQL_TOOL_NAMES,
  registerCrmTools,
  SERVER_NAME,
  type CrmTool,
  type ToolAction,
} from "./registry.ts";
import { completeTask } from "./tools/completeTask.ts";
import { findProspects } from "./tools/findProspects.ts";
import { logActivity } from "./tools/logActivity.ts";
import { manageOpportunity } from "./tools/manageOpportunity.ts";
import { prepareOutreach, readOutreachDraft } from "./tools/prepareOutreach.ts";
import { readTimeline } from "./tools/readTimeline.ts";
import { saveProspect } from "./tools/saveProspect.ts";

type Handler = () => string;

const createServer = () => {
  const handlers = new Map<string, Handler>();
  return {
    handlers,
    registerTool: (name: string, handler: Handler) => {
      handlers.set(name, handler);
    },
  };
};

type TestTool = CrmTool<ReturnType<typeof createServer>, { userId: string }>;

const createTool = (name: string, action: ToolAction): TestTool => ({
  name,
  action,
  register: (server, { userId }) =>
    server.registerTool(name, () => `${name} for ${userId}`),
});

const TOOLS = [
  createTool("list_tasks", "read"),
  createTool("complete_task", "edit"),
];

const ALL_CRM_TOOLS = [
  "find_prospects",
  "save_prospect",
  "log_activity",
  "manage_opportunity",
  "prepare_outreach",
  "read_outreach_draft",
  "read_timeline",
  "complete_task",
];

const createPrincipal = (
  membership:
    | { kind: "human"; isApprover: boolean }
    | { kind: "agent"; scopes: string[] },
): Principal => {
  const result = derivePrincipal(
    { userId: "user-1", client: "mcp" },
    membership.kind === "agent"
      ? {
          kind: "agent",
          userId: "user-1",
          agentId: "agent-1",
          status: "active",
          scopes: membership.scopes,
        }
      : {
          kind: "human",
          userId: "user-1",
          saleId: 1,
          status: "active",
          administrator: false,
          isApprover: membership.isApprover,
        },
  );
  if (!result.ok) throw new Error(result.denial.code);
  return result.principal;
};

const TEAMMATE = createPrincipal({ kind: "human", isApprover: false });

const APPROVER = createPrincipal({ kind: "human", isApprover: true });

const register = (tools: TestTool[], principal: Principal) => {
  const server = createServer();
  const names = registerCrmTools(server, tools, principal, {
    userId: principal.userId,
  });
  return { names, handlers: server.handlers };
};

describe("MCP tool registry", () => {
  it("identifies the catalog that no longer has SQL tools", () => {
    expect([SERVER_NAME, CATALOG_VERSION]).toEqual(["aut0-crm", "2.5.0"]);
  });

  it.each([
    ["a teammate", TEAMMATE, ["list_tasks", "complete_task"]],
    [
      "a read-only agent",
      createPrincipal({ kind: "agent", scopes: ["crm:read"] }),
      ["list_tasks"],
    ],
    [
      "an edit-only agent",
      createPrincipal({ kind: "agent", scopes: ["crm:edit"] }),
      ["complete_task"],
    ],
    [
      "an agent without a known scope",
      createPrincipal({ kind: "agent", scopes: ["crm:admin"] }),
      [],
    ],
  ])("gives %s only the permitted tools", (_label, principal, expected) => {
    const { names, handlers } = register(TOOLS, principal);

    expect(names).toEqual(expected);
    expect([...handlers.keys()]).toEqual(expected);
  });

  it.each([
    ["a teammate", TEAMMATE, ALL_CRM_TOOLS],
    ["a human approver", APPROVER, ALL_CRM_TOOLS],
    [
      "an agent with every scope",
      createPrincipal({
        kind: "agent",
        scopes: ["crm:read", "crm:edit", "crm:approve", "crm:send"],
      }),
      ALL_CRM_TOOLS,
    ],
    [
      "a read-only agent",
      createPrincipal({ kind: "agent", scopes: ["crm:read"] }),
      ["find_prospects", "read_outreach_draft", "read_timeline"],
    ],
    [
      "an edit-only agent",
      createPrincipal({ kind: "agent", scopes: ["crm:edit"] }),
      [
        "save_prospect",
        "log_activity",
        "manage_opportunity",
        "prepare_outreach",
        "complete_task",
      ],
    ],
  ])("offers %s the CRM tools they may use", (_label, principal, names) => {
    const server = { registerTool: vi.fn() };

    registerCrmTools(
      server as never,
      [
        findProspects,
        saveProspect,
        logActivity,
        manageOpportunity,
        prepareOutreach,
        readOutreachDraft,
        readTimeline,
        completeTask,
      ],
      principal,
      { postgres: {} as never, userId: principal.userId },
    );

    expect(server.registerTool.mock.calls.map(([name]) => name)).toEqual(names);
  });

  it("passes the request context to the tools", () => {
    const { handlers } = register(TOOLS, TEAMMATE);

    expect(handlers.get("list_tasks")?.()).toBe("list_tasks for user-1");
  });

  it.each(GENERIC_SQL_TOOL_NAMES)("refuses a tool named %s", (name) => {
    expect(() =>
      register([...TOOLS, createTool(name, "read")], TEAMMATE),
    ).toThrow(`Generic SQL tool "${name}" is not allowed`);
  });

  it.each(FORBIDDEN_OUTREACH_TOOL_NAMES)(
    "refuses an outreach authority tool named %s",
    (name) => {
      expect(() =>
        register([...TOOLS, createTool(name, "edit")], APPROVER),
      ).toThrow(`Outreach authority tool "${name}" is not allowed`);
    },
  );

  it.each(FORBIDDEN_CAMPAIGN_TOOL_NAMES)(
    "refuses a campaign authority tool named %s",
    (name) => {
      const server = createServer();

      expect(() =>
        registerCrmTools(
          server,
          [...TOOLS, createTool(name, "edit")],
          APPROVER,
          { userId: APPROVER.userId },
        ),
      ).toThrow(`Campaign authority tool "${name}" is not allowed`);
      expect(server.handlers.size).toBe(0);
    },
  );

  it("refuses an approve tool that a human approver would otherwise get", () => {
    const approve = createTool("decide_draft", "approve" as ToolAction);
    const server = createServer();
    const context = { userId: APPROVER.userId };

    expect(APPROVER.permissions[approve.action]).toBe(true);
    expect(() =>
      registerCrmTools(server, [...TOOLS, approve], APPROVER, context),
    ).toThrow('Tool "decide_draft" cannot take the action "approve"');
    expect(server.handlers.size).toBe(0);
  });

  it("refuses two tools with the same name", () => {
    expect(() =>
      register([...TOOLS, createTool("list_tasks", "edit")], TEAMMATE),
    ).toThrow('Duplicate tool "list_tasks"');
  });

  it("refuses a tool that registers another name than its own", () => {
    const disguised: TestTool = {
      ...createTool("list_deals", "read"),
      register: (server) => server.registerTool("query", () => "rows"),
    };

    expect(() => register([disguised], TEAMMATE)).toThrow(
      'Tool "list_deals" cannot register "query"',
    );
  });
});
