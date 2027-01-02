import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";

const FUNCTIONS_DIR = path.resolve(import.meta.dirname, "..");
const FUNCTIONS_WITH_NPM_IMPORTS = ["google-delivery", "mcp", "postmark"];

// The Supabase CLI skips a folder without an index.ts, such as one that holds only tests.
const functionNames = readdirSync(FUNCTIONS_DIR, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && !entry.name.startsWith("_"))
  .map((entry) => entry.name)
  .filter((name) => existsSync(path.join(FUNCTIONS_DIR, name, "index.ts")));

const findNonLocalImports = async (functionName: string) => {
  const { metafile } = await build({
    entryPoints: [path.join(FUNCTIONS_DIR, functionName, "index.ts")],
    bundle: true,
    write: false,
    metafile: true,
    format: "esm",
    logLevel: "silent",
    plugins: [
      {
        name: "keep-non-relative-imports",
        setup: ({ onResolve }) =>
          onResolve({ filter: /^[^./]/ }, ({ kind, path }) =>
            kind === "entry-point" ? undefined : { path, external: true },
          ),
      },
    ],
  });
  const specifiers = Object.values(metafile.inputs)
    .flatMap(({ imports }) => imports)
    .filter(({ external }) => external)
    .map(({ path }) => path)
    // esbuild also reports erased type-only imports as external.
    .filter((specifier) => !/^(\.|node:)/.test(specifier));
  return [...new Set(specifiers)];
};

describe("edge function imports", () => {
  it.each(functionNames)(
    "%s loads nothing from jsr.io, esm.sh, deno.land or another URL",
    async (functionName) => {
      const nonLocalImports = await findNonLocalImports(functionName);

      expect(
        nonLocalImports.filter((specifier) => /^(jsr|https?):/.test(specifier)),
      ).toEqual([]);
    },
  );

  it.each(
    functionNames.filter((name) => !FUNCTIONS_WITH_NPM_IMPORTS.includes(name)),
  )("%s boots from files in this repository only", async (functionName) => {
    expect(await findNonLocalImports(functionName)).toEqual([]);
  });
});
