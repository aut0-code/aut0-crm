import { derivePrincipal, type Principal } from "../_shared/principal.ts";
import {
  CATALOG_VERSION,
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

const register = (tools: TestTool[], principal: Principal) => {
  const server = createServer();
  const names = registerCrmTools(server, tools, principal, {
    userId: principal.userId,
  });
  return { names, handlers: server.handlers };
};

describe("MCP tool registry", () => {
  it("identifies the catalog that no longer has SQL tools", () => {
    expect([SERVER_NAME, CATALOG_VERSION]).toEqual(["aut0-crm", "2.4.0"]);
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
    [
      "a teammate",
      TEAMMATE,
      [
        "find_prospects",
        "save_prospect",
        "log_activity",
        "manage_opportunity",
        "read_timeline",
        "complete_task",
      ],
    ],
    [
      "a read-only agent",
      createPrincipal({ kind: "agent", scopes: ["crm:read"] }),
      ["find_prospects", "read_timeline"],
    ],
    [
      "an edit-only agent",
      createPrincipal({ kind: "agent", scopes: ["crm:edit"] }),
      ["save_prospect", "log_activity", "manage_opportunity", "complete_task"],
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
