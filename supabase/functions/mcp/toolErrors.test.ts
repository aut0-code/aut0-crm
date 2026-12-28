import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { logToolCall } from "./toolErrors.ts";

const mcpDir = path.dirname(fileURLToPath(import.meta.url));

const mcpSources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return mcpSources(full);
    if (!entry.name.endsWith(".ts") || entry.name.endsWith(".test.ts")) {
      return [];
    }
    return [full];
  });

describe("logToolCall", () => {
  it("writes one MCP line for the tool and user", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    logToolCall("find_prospects", "user-1", "by=npi limit=10");
    expect(log).toHaveBeenCalledWith(
      "[MCP find_prospects] user=user-1 by=npi limit=10",
    );
    log.mockRestore();
  });

  it("keeps console.log out of MCP tools so a new tool cannot copy the disable", () => {
    const hits = mcpSources(mcpDir).flatMap((file) => {
      if (path.basename(file) === "toolErrors.ts") return [];
      const text = readFileSync(file, "utf8");
      return /console\.log|eslint-disable(?:-next-line)? no-console/.test(text)
        ? [path.relative(mcpDir, file)]
        : [];
    });
    expect(hits).toEqual([]);
  });
});
