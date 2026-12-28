export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function logToolCall(tool: string, userId: string, detail = "") {
  // eslint-disable-next-line no-console
  console.log(
    `[MCP ${tool}] user=${userId}${detail === "" ? "" : ` ${detail}`}`,
  );
}

export function logToolError(tool: string, userId: string, error: unknown) {
  console.error(`[MCP ${tool}] user=${userId} failed: ${errorMessage(error)}`);
}

export function toolError(text: string) {
  return { content: [{ type: "text" as const, text }], isError: true };
}

export function toolAnswer(output: object) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(output) }],
    structuredContent: { ...output },
  };
}
