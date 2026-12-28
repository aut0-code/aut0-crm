import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { migrationVersionProblems } from "./checkMigrationVersions.ts";

const dirs: string[] = [];

const migrationsDir = (files: string[]) => {
  const dir = mkdtempSync(path.join(tmpdir(), "migration-versions-"));
  dirs.push(dir);
  mkdirSync(dir, { recursive: true });
  for (const file of files) writeFileSync(path.join(dir, file), "--\n");
  return dir;
};

afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

describe("migrationVersionProblems", () => {
  it("accepts unique 14-digit versions", () => {
    expect(
      migrationVersionProblems(
        migrationsDir([
          "20261228070000_crm_activity_events.sql",
          "20261228070100_crm_google_cursors.sql",
        ]),
      ),
    ).toEqual([]);
  });

  it("rejects the 20261228070000 collision that broke a fresh database start", () => {
    expect(
      migrationVersionProblems(
        migrationsDir([
          "20261228070000_crm_activity_events.sql",
          "20261228070000_crm_google_cursors.sql",
        ]),
      ),
    ).toEqual([
      "Migration version 20261228070000 is used by 20261228070000_crm_activity_events.sql and 20261228070000_crm_google_cursors.sql. Rename the later file to an unused 14-digit version; a duplicate version fails schema_migrations_pkey on a fresh database.",
    ]);
  });

  it("rejects a filename that is not a 14-digit version plus slug", () => {
    expect(
      migrationVersionProblems(migrationsDir(["crm_interest.sql"])),
    ).toEqual([
      "crm_interest.sql: name migrations as <14-digit version>_<slug>.sql so they apply in order",
    ]);
  });

  it("finds no duplicate versions in supabase/migrations", () => {
    expect(
      migrationVersionProblems(path.resolve("supabase/migrations")),
    ).toEqual([]);
  });
});
