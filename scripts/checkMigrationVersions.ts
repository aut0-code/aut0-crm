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
