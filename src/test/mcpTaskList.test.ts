import { renderTaskListHtml } from "../../supabase/functions/mcp/taskListUi";

const PENDING_TASK = {
  id: 7,
  text: "Send the synthetic quote",
  type: "email",
  due_date: "2030-01-02T00:00:00Z",
  done_date: null,
  contact_name: "Zoé Durand",
  contact_id: 3,
};
const DONE_TASK = {
  ...PENDING_TASK,
  id: 8,
  text: "Call the synthetic clinic",
  done_date: "2030-01-01T00:00:00Z",
};
const TASKS = [PENDING_TASK, DONE_TASK];

const TASK_DELIVERIES = [
  ["ui/notifications/tool-input-partial", { arguments: { tasks: TASKS } }],
  ["ui/notifications/tool-input", { arguments: { tasks: TASKS } }],
  ["ui/notifications/tool-result", { structuredContent: { tasks: TASKS } }],
] as const;

type HostMessage = { id?: number; method?: string; params?: unknown };

const openTaskList = async (canCompleteTasks: boolean) => {
  const frame = document.createElement("iframe");
  const toolCalls: unknown[] = [];
  const send = (message: object) =>
    frame.contentWindow?.postMessage({ jsonrpc: "2.0", ...message }, "*");
  const initialized = new Promise<void>((resolve) => {
    const onMessage = ({ source, data }: MessageEvent<HostMessage>) => {
      if (source !== frame.contentWindow) return;
      if (data.method === "ui/initialize") send({ id: data.id, result: {} });
      if (data.method === "ui/notifications/initialized") resolve();
      if (data.method === "tools/call") {
        toolCalls.push(data.params);
        send({ id: data.id, result: { content: [] } });
      }
    };
    window.addEventListener("message", onMessage);
    onTestFinished(() => {
      window.removeEventListener("message", onMessage);
      frame.remove();
    });
  });
  frame.srcdoc = renderTaskListHtml({
    crmBaseUrl: "https://crm.example.com",
    canCompleteTasks,
  });
  document.body.append(frame);
  await initialized;

  const body = () => frame.contentDocument!.body;
  return {
    send,
    toolCalls,
    text: () => body().innerText,
    buttons: () => [...body().querySelectorAll("button")],
    labels: () =>
      [...body().querySelectorAll("[aria-label]")].map((node) =>
        node.getAttribute("aria-label"),
      ),
  };
};

describe("MCP task list", () => {
  it.each(TASK_DELIVERIES)(
    "shows a reader the tasks without a completion control on %s",
    async (method, params) => {
      const taskList = await openTaskList(false);

      taskList.send({ method, params });

      await expect.poll(taskList.text).toContain(PENDING_TASK.text);
      expect(taskList.text()).toContain(DONE_TASK.text);
      expect(taskList.text()).toContain(PENDING_TASK.contact_name);
      expect(taskList.buttons()).toEqual([]);
      expect(taskList.labels()).toEqual(["Done"]);
    },
  );

  it.each(TASK_DELIVERIES)(
    "lets an editor complete a pending task on %s",
    async (method, params) => {
      const taskList = await openTaskList(true);
      taskList.send({ method, params });
      await expect
        .poll(taskList.labels)
        .toEqual(["Mark as done", "Already done"]);

      taskList.buttons()[0].click();

      await expect
        .poll(taskList.labels)
        .toEqual(["Already done", "Already done"]);
      expect(taskList.toolCalls).toEqual([
        { name: "complete_task", arguments: { id: PENDING_TASK.id } },
      ]);
    },
  );
});
