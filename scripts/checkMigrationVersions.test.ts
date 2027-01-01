import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  mainMigrationFiles,
  migrationVersionProblems,
  outOfOrderMigrations,
} from "./checkMigrationVersions.ts";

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

  it("names every file when three branches picked the same version", () => {
    expect(
      migrationVersionProblems(
        migrationsDir([
          "20261231040000_first.sql",
          "20261231040000_second.sql",
          "20261231040000_third.sql",
        ]),
      ),
    ).toEqual([
      "Migration version 20261231040000 is used by 20261231040000_first.sql and 20261231040000_second.sql and 20261231040000_third.sql. Rename the later file to an unused 14-digit version; a duplicate version fails schema_migrations_pkey on a fresh database.",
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

describe("outOfOrderMigrations", () => {
  const MAIN = ["20261231020000_contacts.sql", "20261231030000_deals.sql"];

  it("rejects a new migration older than the newest one on main", () => {
    expect(
      outOfOrderMigrations(MAIN, [...MAIN, "20261231020500_late.sql"]),
    ).toEqual([
      "20261231020500_late.sql is new but older than 20261231030000_deals.sql, the newest migration on main. Rename it to a version after 20261231030000; the hosted database refuses a migration older than the ones it has applied.",
    ]);
  });

  it("accepts a new migration after the newest one on main", () => {
    expect(
      outOfOrderMigrations(MAIN, [...MAIN, "20261231030001_next.sql"]),
    ).toEqual([]);
  });

  it("accepts older migrations that are already on main", () => {
    expect(outOfOrderMigrations(MAIN, MAIN)).toEqual([]);
  });

  it("leaves a version already used on main to the duplicate check", () => {
    expect(
      outOfOrderMigrations(MAIN, [...MAIN, "20261231030000_same.sql"]),
    ).toEqual([]);
  });

  it("finds no new migration in supabase/migrations older than main's newest", ({
    skip,
  }) => {
    const mainFiles = mainMigrationFiles();
    if (!mainFiles) {
      const reason =
        "origin/main is not in this checkout, so migration order was not checked. Run `git fetch origin main` to check it.";
      // The default reporter that CI uses counts a skipped test but hides its note.
      console.warn(reason);
      skip(reason);
      return;
    }

    expect(
      outOfOrderMigrations(mainFiles, readdirSync("supabase/migrations")),
    ).toEqual([]);
  });
});

describe("mainMigrationFiles", () => {
  it("keeps an accented name, so an earlier new migration is still rejected", () => {
    const repo = mkdtempSync(path.join(tmpdir(), "migration-main-"));
    dirs.push(repo);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
    const files = ["20270101010001_after.sql", "20270101010003_résumé.sql"];
    mkdirSync(path.join(repo, "supabase/migrations"), { recursive: true });
    for (const file of files)
      writeFileSync(path.join(repo, "supabase/migrations", file), "--\n");
    git("init", "--quiet");
    git("add", ".");

    const mainFiles = mainMigrationFiles(git("write-tree"), repo);

    expect(mainFiles).toEqual(files);
    expect(
      outOfOrderMigrations(mainFiles ?? [], [
        ...files,
        "20270101010002_new.sql",
        "20270101010004_next.sql",
      ]),
    ).toEqual([
      "20270101010002_new.sql is new but older than 20270101010003_résumé.sql, the newest migration on main. Rename it to a version after 20270101010003; the hosted database refuses a migration older than the ones it has applied.",
    ]);
  });

  it("returns undefined when the ref is not in the checkout", () => {
    expect(mainMigrationFiles("refs/heads/no-such-ref-921")).toBeUndefined();
  });
});
