import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { optimizeDeps, resolveConfig, type UserConfig } from "vite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const loadAppOptimizeDeps = async () => {
  const { default: config } = await import("../vitest.config.ts");
  const [app] = config.test!.projects as UserConfig[];
  return app.optimizeDeps;
};

describe("dependency cache of the app tests", () => {
  let root: string;

  const write = (file: string, content: string) => {
    const target = path.join(root, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
  };

  const addPackage = (name: string) => {
    write(
      `node_modules/${name}/package.json`,
      JSON.stringify({ name, version: "1.0.0", main: "index.js" }),
    );
    write(`node_modules/${name}/index.js`, "module.exports = {};");
  };

  const bundleDependencies = async () => {
    const config = await resolveConfig(
      {
        root,
        configFile: false,
        logLevel: "silent",
        optimizeDeps: {
          ...(await loadAppOptimizeDeps()),
          entries: ["entry.js"],
        },
      },
      "serve",
    );
    const { optimized } = await optimizeDeps(config);
    return Object.keys(optimized).sort();
  };

  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("CI", "1");
    root = mkdtempSync(path.join(tmpdir(), "vitest-dependency-cache-"));
    write("package.json", JSON.stringify({ name: "fixture" }));
    write("package-lock.json", "{}");
    addPackage("known-dependency");
    addPackage("new-dependency");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  it("bundles a newly imported dependency before the tests when CI restores an older cache", async () => {
    write("entry.js", 'import "known-dependency";');
    expect(await bundleDependencies()).toEqual(["known-dependency"]);

    write("entry.js", 'import "known-dependency"; import "new-dependency";');

    expect(await bundleDependencies()).toEqual([
      "known-dependency",
      "new-dependency",
    ]);
  });
});
