import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { build } from "esbuild";

const VENDOR_DIR = import.meta.dirname;
const REPO_ROOT = path.resolve(VENDOR_DIR, "../../..");
const KYSELY_VERSION = "0.27.2";
const POSTGRES_ROOT = "https://deno.land/x/postgres@v0.17.0";
const DENO_STD_ROOT = "https://deno.land/std@0.160.0";

const readInstalledVersion = (name) =>
  JSON.parse(
    readFileSync(
      path.join(REPO_ROOT, "node_modules", name, "package.json"),
      "utf8",
    ),
  ).version;

const fetchKysely = (directory) => {
  const [{ filename }] = JSON.parse(
    execFileSync(
      "npm",
      [
        "pack",
        `kysely@${KYSELY_VERSION}`,
        "--json",
        "--pack-destination",
        directory,
      ],
      { cwd: REPO_ROOT, encoding: "utf8" },
    ),
  );
  execFileSync("tar", [
    "-xzf",
    path.join(directory, filename),
    "-C",
    directory,
  ]);
  return path.join(directory, "package");
};

const fetchRemote = async (url) => {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response;
};

const loadRemoteModules = {
  name: "load-remote-modules",
  setup: ({ onResolve, onLoad }) => {
    onResolve({ filter: /^https:/ }, ({ path }) => ({
      path,
      namespace: "remote",
    }));
    onResolve({ filter: /^\.{0,2}\//, namespace: "remote" }, (args) => ({
      path: new URL(args.path, args.importer).href,
      namespace: "remote",
    }));
    onLoad({ filter: /.*/, namespace: "remote" }, async ({ path }) => ({
      contents: await (await fetchRemote(path)).text(),
      loader: "ts",
    }));
  },
};

const readLicense = async (location) =>
  location.startsWith("https:")
    ? (await fetchRemote(location)).text()
    : readFileSync(path.resolve(REPO_ROOT, location), "utf8");

const bundle = async ({ name, source, entry, licenses }) => {
  const licenseTexts = await Promise.all(licenses.map(readLicense));
  const { outputFiles, metafile } = await build({
    stdin: {
      contents: `export * from ${JSON.stringify(entry)};`,
      resolveDir: REPO_ROOT,
    },
    absWorkingDir: REPO_ROOT,
    bundle: true,
    write: false,
    metafile: true,
    format: "esm",
    platform: "neutral",
    mainFields: ["module", "main"],
    target: "es2022",
    minifyWhitespace: true,
    minifySyntax: true,
    legalComments: "eof",
    footer: { js: `/*\n${licenseTexts.join("\n")}*/` },
    plugins: [loadRemoteModules],
  });
  const external = Object.values(metafile.outputs)
    .flatMap(({ imports }) => imports)
    .map(({ path }) => path);
  if (external.length > 0) {
    throw new Error(`${name} still imports ${external.join(", ")}`);
  }
  const { contents } = outputFiles[0];
  writeFileSync(path.join(VENDOR_DIR, "esm", `${name}.js`), contents);
  const sha256 = createHash("sha256").update(contents).digest("hex");
  return [name, { source, sha256 }];
};

const scratch = mkdtempSync(path.join(tmpdir(), "vendor-"));
try {
  const kyselyDir = fetchKysely(scratch);
  const libraries = [
    {
      name: "supabase-js",
      source: `npm:@supabase/supabase-js@${readInstalledVersion("@supabase/supabase-js")}`,
      entry: "@supabase/supabase-js",
      licenses: ["node_modules/@supabase/supabase-js/LICENSE"],
    },
    {
      name: "jose",
      source: `npm:jose@${readInstalledVersion("jose")}`,
      entry: "jose",
      licenses: ["node_modules/jose/LICENSE.md"],
    },
    {
      name: "zod",
      source: `npm:zod@${readInstalledVersion("zod")}`,
      entry: "zod",
      licenses: ["node_modules/zod/LICENSE"],
    },
    {
      name: "kysely",
      source: `npm:kysely@${KYSELY_VERSION}`,
      entry: path.join(kyselyDir, "dist/esm/index.js"),
      licenses: [path.join(kyselyDir, "LICENSE")],
    },
    {
      name: "postgres",
      source: `${POSTGRES_ROOT}/mod.ts`,
      entry: `${POSTGRES_ROOT}/mod.ts`,
      licenses: [`${POSTGRES_ROOT}/LICENSE`, `${DENO_STD_ROOT}/LICENSE`],
    },
  ];
  const manifest = Object.fromEntries(await Promise.all(libraries.map(bundle)));
  writeFileSync(
    path.join(VENDOR_DIR, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
