import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { check, resolveConfig } from "prettier";
import { afterEach, beforeEach, expect, it } from "vitest";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const COMPONENT = "src/components/atomic-crm/contacts/NewComponent.tsx";

let root: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "generate-registry-"));
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

it("lists a new component in a registry that passes the Prettier check", async () => {
  const registryPath = path.join(root, "registry.json");
  copyFileSync(path.join(REPO_ROOT, "registry.json"), registryPath);
  mkdirSync(path.join(root, path.dirname(COMPONENT)), { recursive: true });
  writeFileSync(path.join(root, COMPONENT), "");
  const prettierConfig = await resolveConfig(
    path.join(REPO_ROOT, "registry.json"),
  );

  execFileSync(
    process.execPath,
    [path.join(REPO_ROOT, "scripts/generate-registry.mjs")],
    { cwd: root },
  );

  const registry = readFileSync(registryPath, "utf-8");
  expect(registry).toContain(COMPONENT);
  expect(await check(registry, { ...prettierConfig, parser: "json" })).toBe(
    true,
  );
});
