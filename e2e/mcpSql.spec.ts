import type { APIRequestContext } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { expect, test } from "./fixtures";

const SUPABASE_URL = process.env.VITE_SUPABASE_URL ?? "http://127.0.0.1:54341";
const AUTH_OPTIONS = {
  auth: { autoRefreshToken: false, persistSession: false },
};

const adminSupabase = createClient(
  SUPABASE_URL,
  process.env.SERVICE_ROLE_KEY!,
  AUTH_OPTIONS,
);

const PROTOCOL_VERSION = "2025-06-18";
const TASK_TEXT = "Send the synthetic quote";
const CONTACT_NAME = "Zoé Durand";
const FORGE_SQL =
  "SELECT current_user, set_config('request.jwt.claims', 'forged', true) FROM tasks";

const INITIALIZE = {
  method: "initialize",
  params: {
    protocolVersion: PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: "synthetic-client", version: "1.0.0" },
  },
};
const LIST_TOOLS = { method: "tools/list", params: {} };
const callOf = (name: string, args: Record<string, unknown> = {}) => ({
  method: "tools/call",
  params: { name, arguments: args },
});

async function signIn(email: string) {
  const supabase = createClient(
    SUPABASE_URL,
    process.env.VITE_SB_PUBLISHABLE_KEY!,
    AUTH_OPTIONS,
  );
  const { data, error } = await supabase.auth.signInWithPassword({
    email,
    password: "password",
  });
  if (error) throw new Error("Failed to sign in: " + error.message);
  return data.session.access_token;
}

async function updateAuthUser(
  userId: string,
  attributes: { app_metadata?: object; ban_duration?: string },
) {
  const { error } = await adminSupabase.auth.admin.updateUserById(
    userId,
    attributes,
  );
  if (error) throw new Error("Failed to update user: " + error.message);
}

async function post(
  request: APIRequestContext,
  token: string | null,
  message: { method: string; params: object },
) {
  const response = await request.post(SUPABASE_URL + "/functions/v1/mcp", {
    headers: {
      ...(token && { Authorization: "Bearer " + token }),
      Accept: "application/json, text/event-stream",
    },
    data: { jsonrpc: "2.0", id: 1, ...message },
  });
  return { status: response.status(), body: await response.text() };
}

async function send(
  request: APIRequestContext,
  token: string,
  message: { method: string; params: object },
) {
  const { status, body } = await post(request, token, message);
  expect(status, body).toBe(200);
  return JSON.parse(body.match(/^data: ([^\n]*)/m)?.[1] ?? body);
}

async function readTaskListOffer(request: APIRequestContext, token: string) {
  const tools = await send(request, token, LIST_TOOLS);
  const resources = await send(request, token, {
    method: "resources/list",
    params: {},
  });
  const page = await send(request, token, {
    method: "resources/read",
    params: { uri: "ui://atomic-crm/task-list" },
  });
  return {
    descriptions: JSON.stringify([tools.result, resources.result]),
    html: page.result.contents[0].text as string,
  };
}

async function listToolNames(request: APIRequestContext, token: string) {
  const { result } = await send(request, token, LIST_TOOLS);
  return result.tools.map(({ name }: { name: string }) => name).sort();
}

const toolNotFound = (name: string) => ({
  jsonrpc: "2.0",
  id: 1,
  error: { code: -32602, message: `Tool ${name} not found` },
});

test.describe("MCP tools", () => {
  test.skip(({ isMobile }) => isMobile, "no UI involved");

  let john: { id: number; user_id: string };
  let taskId: number;

  const signInAgent = async (scopes: string[]) => {
    await updateAuthUser(john.user_id, {
      app_metadata: {
        crm_role: "agent",
        crm_agent_id: "synthetic-agent",
        crm_scopes: scopes,
      },
    });
    return signIn("john@example.com");
  };

  test.beforeEach(async ({ createSales, createContact }) => {
    await createSales({
      first_name: "Ada",
      last_name: "Admin",
      email: "ada@example.com",
      password: "password",
      administrator: true,
    });
    john = await createSales({
      first_name: "John",
      last_name: "Doe",
      email: "john@example.com",
      password: "password",
    });
    const contact = await createContact({
      first_name: "Zoé",
      last_name: "Durand",
      sales_id: john.id,
    });
    const { data, error } = await adminSupabase
      .from("tasks")
      .insert({
        contact_id: contact.id,
        sales_id: john.id,
        text: TASK_TEXT,
        type: "email",
        due_date: "2030-01-02T00:00:00Z",
      })
      .select("id")
      .single();
    if (error) throw new Error("Failed to create task: " + error.message);
    taskId = data.id;
  });

  test("initializes with a stable catalog version", async ({ request }) => {
    const token = await signIn("john@example.com");

    const { result } = await send(request, token, INITIALIZE);

    expect(result.protocolVersion).toBe(PROTOCOL_VERSION);
    expect(result.serverInfo).toEqual({ name: "aut0-crm", version: "2.6.0" });
  });

  test("gives a teammate the read and edit tools", async ({ request }) => {
    const token = await signIn("john@example.com");

    expect(await listToolNames(request, token)).toEqual([
      "complete_task",
      "display_task_list",
      "find_prospects",
      "list_tasks",
      "log_activity",
      "manage_opportunity",
      "prepare_campaign",
      "prepare_outreach",
      "preview_campaign_audience",
      "read_campaign",
      "read_outreach_draft",
      "read_timeline",
      "save_prospect",
    ]);

    const listed = await send(request, token, callOf("list_tasks"));
    expect(listed.result.structuredContent.tasks).toEqual([
      expect.objectContaining({
        id: taskId,
        text: TASK_TEXT,
        contact_name: CONTACT_NAME,
        done_date: null,
      }),
    ]);

    await send(request, token, callOf("complete_task", { id: taskId }));
    const pending = await send(request, token, callOf("list_tasks"));
    const all = await send(
      request,
      token,
      callOf("list_tasks", { include_done: true }),
    );
    expect(pending.result.structuredContent.tasks).toEqual([]);
    expect(all.result.structuredContent.tasks).toEqual([
      expect.objectContaining({ id: taskId, done_date: expect.any(String) }),
    ]);
  });

  test("gives a read-only agent the read tools only", async ({ request }) => {
    const token = await signInAgent(["crm:read"]);

    expect(await listToolNames(request, token)).toEqual([
      "display_task_list",
      "find_prospects",
      "list_tasks",
      "preview_campaign_audience",
      "read_campaign",
      "read_outreach_draft",
      "read_timeline",
    ]);
    expect(
      await send(request, token, callOf("complete_task", { id: taskId })),
    ).toEqual(toolNotFound("complete_task"));
    expect(await send(request, token, callOf("prepare_campaign"))).toEqual(
      toolNotFound("prepare_campaign"),
    );

    const listed = await send(request, token, callOf("list_tasks"));
    expect(listed.result.structuredContent.tasks).toEqual([
      expect.objectContaining({ id: taskId, done_date: null }),
    ]);
  });

  test("saves a prospect once and finds it again", async ({ request }) => {
    const token = await signIn("john@example.com");
    const input = {
      request_key: "synthetic-save-1",
      type: "provider",
      first_name: "Nia",
      channels: [{ kind: "email", value: "nia@example.invalid" }],
      research: { relationship_flags: { known_client: null } },
    };

    const saved = await send(request, token, callOf("save_prospect", input));
    const replayed = await send(request, token, callOf("save_prospect", input));
    const found = await send(
      request,
      token,
      callOf("find_prospects", { email: "nia@example.invalid" }),
    );

    const { id, revision } = saved.result.structuredContent;
    expect(replayed.result.structuredContent).toEqual({
      type: "provider",
      id,
      revision: null,
      replayed: true,
    });
    expect(found.result.structuredContent.candidates).toEqual([
      expect.objectContaining({ type: "provider", id, revision, name: "Nia" }),
    ]);
  });

  test("logs an agent's touch and follow-up once and completes it", async ({
    request,
  }) => {
    const token = await signInAgent(["crm:read", "crm:edit"]);
    const { data: contact } = await adminSupabase
      .from("contacts")
      .select("id")
      .single()
      .throwOnError();
    const input = {
      request_key: "synthetic-touch-1",
      channel: "call",
      direction: "inbound",
      occurred_at: "2026-01-02T09:00:00Z",
      summary: "Asked for a synthetic quote",
      provider_id: contact.id,
      follow_up: { text: "Call back", due_date: "2030-01-03T00:00:00Z" },
    };

    const logged = await send(request, token, callOf("log_activity", input));
    const replayed = await send(request, token, callOf("log_activity", input));
    const { event_id, task_id } = logged.result.structuredContent;
    await send(request, token, callOf("complete_task", { id: task_id }));
    const read = await send(
      request,
      token,
      callOf("read_timeline", { provider_id: contact.id }),
    );

    expect(replayed.result.structuredContent).toEqual({
      event_id,
      task_id,
      replayed: true,
    });
    expect(read.result.structuredContent.entries).toEqual([
      expect.objectContaining({
        id: event_id,
        actor_type: "agent",
        actor_id: john.user_id,
        source: "mcp",
        direction: "inbound",
        occurred_at: "2026-01-02T09:00:00.000000Z",
      }),
    ]);
    const { data: tasks } = await adminSupabase
      .from("tasks")
      .select("id, done_date")
      .eq("text", "Call back")
      .throwOnError();
    expect(tasks).toEqual([{ id: task_id, done_date: expect.any(String) }]);
  });

  for (const [label, canComplete, getToken] of [
    ["a teammate", true, () => signIn("john@example.com")],
    ["a read-only agent", false, () => signInAgent(["crm:read"])],
  ] as const) {
    test(`${canComplete ? "offers" : "does not offer"} ${label} task completion`, async ({
      request,
      page,
    }) => {
      const token = await getToken();

      const { descriptions, html } = await readTaskListOffer(request, token);
      await page.setContent(html);
      await page.evaluate((text) => {
        window.postMessage(
          {
            jsonrpc: "2.0",
            method: "ui/notifications/tool-input",
            params: { arguments: { tasks: [{ id: 1, text }] } },
          },
          "*",
        );
      }, TASK_TEXT);

      await expect(page.getByText(TASK_TEXT)).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Mark as done" }),
      ).toHaveCount(canComplete ? 1 : 0);
      expect(/mark (each task )?as done|mark-as-done/.test(descriptions)).toBe(
        canComplete,
      );
    });
  }

  for (const name of [
    "query",
    "mutate",
    "get_schema",
    "execute_sql",
    "sql",
    "approve_campaign",
    "start_campaign",
    "set_campaign_inboxes",
    "save_campaign_sending",
    "no_such_tool",
  ]) {
    test(`answers ${name} with a structured error`, async ({ request }) => {
      const token = await signIn("john@example.com");

      const answer = await send(
        request,
        token,
        callOf(name, { sql: FORGE_SQL }),
      );

      expect(answer).toEqual(toolNotFound(name));
    });
  }

  for (const [label, token] of [
    ["no token", null],
    ["an invalid token", "not-a-token"],
  ] as const) {
    test(`refuses a client with ${label}`, async ({ request }) => {
      for (const message of [INITIALIZE, LIST_TOOLS, callOf("list_tasks")]) {
        const { status, body } = await post(request, token, message);

        expect(status, message.method).toBe(401);
        expect(body).not.toContain(TASK_TEXT);
        expect(body).not.toContain(CONTACT_NAME);
      }
    });
  }

  const DENIALS: [
    label: string,
    code: string,
    getToken: () => Promise<string>,
  ][] = [
    [
      "a teammate disabled after signing in",
      "membership_revoked",
      async () => {
        const token = await signIn("john@example.com");
        const { error } = await adminSupabase
          .from("sales")
          .update({ disabled: true })
          .eq("id", john.id);
        if (error) throw new Error("Failed to disable: " + error.message);
        return token;
      },
    ],
    [
      "a user banned after signing in",
      "membership_revoked",
      async () => {
        const token = await signIn("john@example.com");
        await updateAuthUser(john.user_id, { ban_duration: "24h" });
        return token;
      },
    ],
    [
      "an agent without the read scope",
      "scope_denied",
      () => signInAgent(["crm:edit"]),
    ],
  ];

  for (const [label, code, getToken] of DENIALS) {
    test(`refuses ${label}`, async ({ request }) => {
      const token = await getToken();

      for (const message of [INITIALIZE, LIST_TOOLS, callOf("list_tasks")]) {
        const { status, body } = await post(request, token, message);

        expect(status, message.method).toBe(403);
        expect(JSON.parse(body)).toMatchObject({ code });
        expect(body).not.toContain(TASK_TEXT);
        expect(body).not.toContain(CONTACT_NAME);
      }
    });
  }
});
