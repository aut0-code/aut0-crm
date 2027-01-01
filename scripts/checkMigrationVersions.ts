import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";

const VERSION_NAME = /^(\d{14})_.+\.sql$/;

export const migrationVersionProblems = (dir: string): string[] => {
  const files = readdirSync(dir)
    .filter((name) => name.endsWith(".sql"))
    .sort();
  const byVersion = new Map<string, string[]>();
  const problems: string[] = [];

  for (const file of files) {
    const match = VERSION_NAME.exec(file);
    if (!match) {
      problems.push(
        `${file}: name migrations as <14-digit version>_<slug>.sql so they apply in order`,
      );
      continue;
    }
    const version = match[1];
    const named = byVersion.get(version) ?? [];
    named.push(file);
    byVersion.set(version, named);
  }

  for (const [version, named] of byVersion) {
    if (named.length < 2) continue;
    problems.push(
      `Migration version ${version} is used by ${named.join(" and ")}. Rename the later file to an unused 14-digit version; a duplicate version fails schema_migrations_pkey on a fresh database.`,
    );
  }

  return problems;
};

const versionOf = (file: string): string | undefined =>
  VERSION_NAME.exec(file)?.[1];

export const outOfOrderMigrations = (
  mainFiles: string[],
  branchFiles: string[],
): string[] => {
  const newest = mainFiles.filter(versionOf).sort().at(-1);
  const newestVersion = newest && versionOf(newest);
  if (!newestVersion) return [];

  return branchFiles
    .filter((file) => {
      const version = versionOf(file);
      return version && version < newestVersion && !mainFiles.includes(file);
    })
    .map(
      (file) =>
        `${file} is new but older than ${newest}, the newest migration on main. Rename it to a version after ${newestVersion}; the hosted database refuses a migration older than the ones it has applied.`,
    );
};

export const mainMigrationFiles = (
  ref = "origin/main",
  cwd = process.cwd(),
): string[] | undefined => {
  try {
    return execFileSync(
      "git",
      ["ls-tree", "-z", "--name-only", `${ref}:supabase/migrations`],
      { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    )
      .split("\0")
      .filter(Boolean);
  } catch {
    return undefined;
  }
};
