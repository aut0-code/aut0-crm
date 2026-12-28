import { isDeepStrictEqual } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

export type Row = Record<string, unknown>;
export type Fetch = (request: Request) => Promise<Response>;

// Later steps need the ids of this call, so the run cannot go on without it.
export class RefusedCall extends Error {}

export const checks: { passed: string[]; failed: Row[] } = {
  passed: [],
  failed: [],
};
export const transcript: Row[] = [];

export function check(name: string, actual: unknown, expected: unknown) {
  if (isDeepStrictEqual(actual, expected)) checks.passed.push(name);
  else checks.failed.push({ check: name, expected, actual });
}

export async function connect(family: string, userId: string, serve: Fetch) {
  const client = new Client({
    name: `${family}-family-simulation`,
    version: "1.0.0",
  });
  const transport = new StreamableHTTPClientTransport(
    new URL("http://crm.invalid/functions/v1/mcp"),
    {
      fetch: (url, init) => serve(new Request(url, init)),
      requestInit: { headers: { Authorization: `Bearer ${userId}` } },
    },
  );
  await client.connect(transport);

  const attempt = async (tool: string, input: Row) => {
    const answer = await client.callTool({ name: tool, arguments: input });
    const [{ text }] = answer.content as { text: string }[];
    return { isError: answer.isError === true, text, answer };
  };
  return {
    family,
    userId,
    attempt,
    server: () => client.getServerVersion(),
    async toolNames() {
      const { tools } = await client.listTools();
      const names = tools.map(({ name }) => name).sort();
      transcript.push({ client: family, request: "tools/list", tools: names });
      return names;
    },
    async call(
      tool: string,
      input: Row,
      evidenceFields: string[],
      label?: string,
    ) {
      const { isError, text, answer } = await attempt(tool, input);
      if (isError) {
        checks.failed.push({
          check: `${family}: ${label ?? tool} answers`,
          expected: "an answer",
          actual: "a refusal, printed on stderr",
        });
        throw new RefusedCall(text);
      }
      const output = answer.structuredContent as Row;
      transcript.push({
        client: family,
        request: label ?? tool,
        ...Object.fromEntries(
          evidenceFields.map((field) => [field, output[field]]),
        ),
      });
      return output;
    },
  };
}

export type McpClient = Awaited<ReturnType<typeof connect>>;
