import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { schemaInventoryProblems } from "./schemaInventory.ts";

const dirs: string[] = [];

const fixture = (migrations: Record<string, string>, schemas: string) => {
  const root = mkdtempSync(path.join(tmpdir(), "schema-inventory-"));
  dirs.push(root);
  const migrationsDir = path.join(root, "migrations");
  const schemasDir = path.join(root, "schemas");
  mkdirSync(migrationsDir);
  mkdirSync(schemasDir);
  for (const [name, sql] of Object.entries(migrations)) {
    writeFileSync(path.join(migrationsDir, name), sql);
  }
  writeFileSync(path.join(schemasDir, "01_tables.sql"), schemas);
  return { migrationsDir, schemasDir };
};

afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

describe("schemaInventoryProblems", () => {
  it("accepts a table declared in both the migration and the schema", () => {
    const { migrationsDir, schemasDir } = fixture(
      {
        "20261227160500_crm_audit.sql":
          "create table if not exists public.crm_audit_events (id bigint);",
      },
      "create table public.crm_audit_events (id bigint);",
    );
    expect(schemaInventoryProblems(migrationsDir, schemasDir)).toEqual([]);
  });

  it("follows a table rename so the old name is not reported missing", () => {
    const { migrationsDir, schemasDir } = fixture(
      {
        "20240730075029_init_db.sql":
          'create table public."contactNotes" (id bigint); create policy "Contact Notes Delete Policy" on public."contactNotes" for delete using (true);',
        "20260115150819_snake_case_renaming.sql":
          'alter table "public"."contactNotes" rename to "contact_notes";',
      },
      'create table public.contact_notes (id bigint); create policy "Contact Notes Delete Policy" on public.contact_notes for delete using (true);',
    );
    expect(schemaInventoryProblems(migrationsDir, schemasDir)).toEqual([]);
  });

  it("rejects the audit table that landed only in a migration", () => {
    const { migrationsDir, schemasDir } = fixture(
      {
        "20261227160500_crm_audit.sql":
          "create table if not exists public.crm_audit_events (id bigint);",
      },
      "create table public.companies (id bigint);",
    );
    expect(schemaInventoryProblems(migrationsDir, schemasDir)).toEqual([
      "Declare table public.crm_audit_events in supabase/schemas/01_tables.sql. Last created in supabase/migrations/20261227160500_crm_audit.sql.",
    ]);
  });

  it("rejects a function that returns a view created later in schema order", () => {
    const root = mkdtempSync(path.join(tmpdir(), "schema-inventory-"));
    dirs.push(root);
    const migrationsDir = path.join(root, "migrations");
    const schemasDir = path.join(root, "schemas");
    mkdirSync(migrationsDir);
    mkdirSync(schemasDir);
    writeFileSync(
      path.join(migrationsDir, "20261227160150_crm_sales_report.sql"),
      "create view public.sales_report as select 1 as id; create function public.get_sales_report() returns setof public.sales_report language sql as $$ select * from public.sales_report $$;",
    );
    writeFileSync(
      path.join(schemasDir, "02_functions.sql"),
      "create function public.get_sales_report() returns setof public.sales_report language sql as $$ select 1 $$;",
    );
    writeFileSync(
      path.join(schemasDir, "03_views.sql"),
      "create view public.sales_report as select 1 as id;",
    );
    expect(schemaInventoryProblems(migrationsDir, schemasDir)).toEqual([
      "Create view public.sales_report before function public.get_sales_report. supabase/schemas files load in filename order, and the function returns that view.",
    ]);
  });

  it("finds no missing tables, views, functions or policies in supabase/schemas", () => {
    expect(
      schemaInventoryProblems(
        path.resolve("supabase/migrations"),
        path.resolve("supabase/schemas"),
      ),
    ).toEqual([]);
  });
});
