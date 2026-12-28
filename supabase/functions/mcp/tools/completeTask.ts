import type { McpServer } from "npm:@modelcontextprotocol/server@2.3.1";
import { z } from "npm:zod@^4.3.6";
import {
  RefusedRequest,
  refusalOf,
  runTaskCommand,
  TASK_NOT_OPEN,
  type TaskResult,
} from "../crmCommands.ts";
import type { CrmTool } from "../registry.ts";
import type { RlsPostgres, SqlQuery } from "../rlsPostgres.ts";
import { logToolError, toolAnswer, toolError } from "../toolErrors.ts";
import { recordId } from "./findProspects.ts";
import { requestKey } from "./saveProspect.ts";

async function completeWithoutKey(
  query: SqlQuery,
  id: number,
): Promise<TaskResult> {
  await query(
    "select set_config('crm.audit_reason', 'followup_completed', true)",
  );
  const completed = await query(
    "update public.tasks set done_date = now() where id = $1 and done_date is null returning id",
    [id],
  );
  if (completed.length > 0) return { task_id: id, replayed: false };
  const done = await query("select id from public.tasks where id = $1", [id]);
  if (done.length === 0) {
    throw new RefusedRequest(TASK_NOT_OPEN);
  }
  return { task_id: id, replayed: true };
}

export const completeTask: CrmTool<
  McpServer,
  { postgres: RlsPostgres; userId: string }
> = {
  name: "complete_task",
  action: "edit",
  register(server, { postgres, userId }) {
    server.registerTool(
      "complete_task",
      {
        title: "Mark Task Done",
        description:
          "Mark a single task as done by id. Used by the task-list UI when the user clicks a task's checkmark, and also callable directly by the model. When replayed is true, the task was already done and nothing was written again.",
        inputSchema: z.object({
          id: recordId.describe("The id of the task to mark as done"),
          request_key: requestKey
            .optional()
            .describe(
              "Unique key you choose for this completion. Send the same key and id to retry it safely",
            ),
        }),
        annotations: { idempotentHint: true },
        _meta: {
          ui: {
            visibility: ["model", "app"],
          },
        },
      },
      async ({ id, request_key }) => {
        // eslint-disable-next-line no-console
        console.log(`[MCP complete_task] user=${userId} id=${id}`);
        try {
          return toolAnswer(
            await postgres.transaction((query) =>
              request_key === undefined
                ? completeWithoutKey(query, id)
                : runTaskCommand(query, request_key, "complete_task", {
                    task_id: id,
                  }),
            ),
          );
        } catch (error) {
          const refusal = refusalOf(error);
          if (refusal) {
            return toolError(`Error: nothing was written. ${refusal}`);
          }
          logToolError("complete_task", userId, error);
          return toolError(`Error: could not mark task ${id} as done.`);
        }
      },
    );
  },
};
