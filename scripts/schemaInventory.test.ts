import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  schemaInventoryProblems,
  schemaParityProblems,
} from "./schemaInventory.ts";

type SqlFiles = Record<string, string>;

const REPO_SQL_DIRS = [
  path.resolve("supabase/migrations"),
  path.resolve("supabase/schemas"),
] as const;

const dirs: string[] = [];

const fixture = (
  migrations: SqlFiles,
  schemas: SqlFiles,
): [migrationsDir: string, schemasDir: string] => {
  const root = mkdtempSync(path.join(tmpdir(), "schema-inventory-"));
  dirs.push(root);
  const write = (name: string, files: SqlFiles) => {
    const dir = path.join(root, name);
    mkdirSync(dir);
    for (const [file, sql] of Object.entries(files)) {
      writeFileSync(path.join(dir, file), sql);
    }
    return dir;
  };
  return [write("migrations", migrations), write("schemas", schemas)];
};

afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

describe("schemaInventoryProblems", () => {
  const inventory = (migrations: SqlFiles, schemas: SqlFiles) =>
    schemaInventoryProblems(...fixture(migrations, schemas));

  it("finds every object the repository's migrations create declared in its schemas", () => {
    expect(schemaInventoryProblems(...REPO_SQL_DIRS)).toEqual([]);
  });

  it("accepts a table declared in both the migration and the schema", () => {
    const problems = inventory(
      {
        "20261227160500_crm_audit.sql":
          "create table if not exists public.crm_audit_events (id bigint);",
      },
      {
        "01_tables.sql": "create table public.crm_audit_events (id bigint);",
      },
    );

    expect(problems).toEqual([]);
  });

  it("follows a renamed table and the policies attached to it", () => {
    const problems = inventory(
      {
        "20240730075029_init_db.sql":
          'create table public."contactNotes" (id bigint); create policy "Contact Notes Delete Policy" on public."contactNotes" for delete using (true);',
        "20260115150819_snake_case_renaming.sql":
          'alter table "public"."contactNotes" rename to "contact_notes";',
      },
      {
        "01_tables.sql":
          'create table public.contact_notes (id bigint); create policy "Contact Notes Delete Policy" on public.contact_notes for delete using (true);',
      },
    );

    expect(problems).toEqual([]);
  });

  it("follows a renamed policy and names the migration that created it", () => {
    const migrations = {
      "20260101000000_notes.sql":
        'create table public.notes (id bigint); create policy "Old name" on public.notes using (true);',
      "20260102000000_rename.sql":
        'alter policy "Old name" on public.notes rename to "New name";',
    };
    const table = "create table public.notes (id bigint);";

    const declared = inventory(migrations, {
      "01_tables.sql": `${table} create policy "New name" on public.notes using (true);`,
    });
    const undeclared = inventory(migrations, { "01_tables.sql": table });

    expect(declared).toEqual([]);
    expect(undeclared).toEqual([
      "Declare policy New name on public.notes in supabase/schemas/05_policies.sql. Last created in supabase/migrations/20260101000000_notes.sql.",
    ]);
  });

  it("names each missing table, view, function and policy with the migration that last created it", () => {
    const problems = inventory(
      {
        "20260101000000_first.sql": `
          create table public.notes (id bigint);
          create view public.note_report as select 1 as id;
          create function public.note_count() returns bigint language sql as $$ select 1 $$;
          create policy "Members read notes" on public.notes using (true);`,
        "20260102000000_second.sql": `
          create or replace function public.note_count() returns bigint language sql as $$ select 2 $$;
          drop policy "Members read notes" on public.notes;
          create policy "Members read notes" on public.notes using (false);`,
      },
      { "01_tables.sql": "create table public.companies (id bigint);" },
    );

    expect(problems).toEqual([
      "Declare table public.notes in supabase/schemas/01_tables.sql. Last created in supabase/migrations/20260101000000_first.sql.",
      "Declare view public.note_report in supabase/schemas/03_views.sql. Last created in supabase/migrations/20260101000000_first.sql.",
      "Declare function public.note_count in supabase/schemas/02_functions.sql. Last created in supabase/migrations/20260102000000_second.sql.",
      "Declare policy Members read notes on public.notes in supabase/schemas/05_policies.sql. Last created in supabase/migrations/20260102000000_second.sql.",
    ]);
  });

  it("applies drops in statement order and drops a table's policies with it", () => {
    const problems = inventory(
      {
        "20260101000000_scratch.sql": `
          create table public.scratch (id bigint);
          create policy "Members read scratch" on public.scratch using (true);
          drop table public.scratch;`,
      },
      { "01_tables.sql": "create table public.companies (id bigint);" },
    );

    expect(problems).toEqual([]);
  });

  it("ignores a declaration that is commented out", () => {
    const problems = inventory(
      {
        "20260101000000_notes.sql":
          "create table public.notes (id bigint); -- don't create table public.ghost",
      },
      {
        "01_tables.sql": `
          -- create table public.notes (id bigint);
          /* create table public.notes (id bigint); */`,
      },
    );

    expect(problems).toEqual([
      "Declare table public.notes in supabase/schemas/01_tables.sql. Last created in supabase/migrations/20260101000000_notes.sql.",
    ]);
  });

  it("rejects a function that returns a view created later in schema order", () => {
    const view = "create view public.sales_report as select 1 as id;";
    const report =
      "create function public.get_sales_report() returns setof public.sales_report language sql as $$ select * from public.sales_report $$;";
    const migrations = {
      "20261227160150_crm_sales_report.sql": `${view} ${report}`,
    };

    const functionFirst = inventory(migrations, {
      "02_functions.sql": report,
      "03_views.sql": view,
    });
    const viewFirst = inventory(migrations, {
      "03_views.sql": view,
      "04_functions.sql": report,
    });

    expect(functionFirst).toEqual([
      "Create view public.sales_report before function public.get_sales_report. supabase/schemas files load in filename order, and the function returns that view.",
    ]);
    expect(viewFirst).toEqual([]);
  });
});

describe("schemaParityProblems", { timeout: 60_000 }, () => {
  const parity = (migrations: SqlFiles | string, schemas: SqlFiles | string) =>
    schemaParityProblems(
      ...fixture(
        typeof migrations === "string"
          ? { "20260101000000_init.sql": migrations }
          : migrations,
        typeof schemas === "string" ? { "01_tables.sql": schemas } : schemas,
      ),
    );

  const NOTES = "create table public.notes (id bigint, body text);";

  it("finds no difference between the repository's migrations and schemas", async () => {
    expect(await schemaParityProblems(...REPO_SQL_DIRS)).toEqual([]);
  });

  it("accepts schemas that reach the migrations' catalog by another route", async () => {
    const problems = await parity(
      {
        "20260101000000_init.sql": `
          create extension if not exists "pg_net" with schema "extensions";
          create schema crm_private;
          create table public.old_notes (id bigint primary key, body text);
          create view public.note_bodies with (security_invoker = on) as select body from public.old_notes;
          create function crm_private.touch_note() returns trigger language plpgsql set search_path to '' as $$
begin
  return new;
end;
$$;`,
        "20260102000000_finish.sql": `
          alter table public.old_notes rename to notes;
          alter table public.notes rename constraint old_notes_pkey to notes_pkey;
          alter table public.notes add column owner_id uuid default auth.uid();
          alter table public.notes alter column body set not null;
          alter table public.notes enable row level security;
          create policy "Members read notes" on public.notes for select to authenticated using (owner_id = auth.uid());
          create policy "Members read files" on storage.objects for select to authenticated using (bucket_id = 'attachments');
          create trigger touch_note before update on public.notes for each row execute function crm_private.touch_note();
          create trigger on_user after insert on auth.users for each row execute function crm_private.touch_note();
          revoke all on public.notes from anon;
          revoke all on public.notes from authenticated;
          grant select on public.notes to authenticated;
          grant update (body) on public.notes to authenticated;`,
      },
      {
        "01_tables.sql": `
          create extension if not exists "supabase_vault" with schema "vault";
          create schema crm_private;
          create table public.notes (
            id bigint primary key,
            owner_id uuid default auth.uid(),
            body text not null
          );
          alter table public.notes enable row level security;`,
        "02_functions.sql":
          "create function crm_private.touch_note() returns trigger language plpgsql set search_path to '' as $$\r\nbegin\r\n  return new;\r\nend;\r\n$$;",
        "03_views.sql":
          "create view public.note_bodies with (security_invoker = on) as select notes.body from public.notes;",
        "04_triggers.sql": `
          create trigger touch_note before update on public.notes for each row execute function crm_private.touch_note();
          create trigger on_user after insert on auth.users for each row execute function crm_private.touch_note();`,
        "05_policies.sql": `
          create policy "Members read notes" on public.notes for select to authenticated using (owner_id = auth.uid());
          create policy "Members read files" on storage.objects for select to authenticated using (bucket_id = 'attachments');`,
        "06_grants.sql": `
          revoke all on public.notes from anon, authenticated;
          grant select, update (body) on public.notes to authenticated;`,
      },
    );

    expect(problems).toEqual([]);
  });

  it("reports an object that only one side creates", async () => {
    const problems = await parity(
      `${NOTES} revoke all on public.notes from anon, authenticated, service_role;`,
      "create view public.note_report as select 1 as id; revoke all on public.note_report from anon, authenticated, service_role;",
    );

    expect(problems).toEqual([
      "grants on table public.notes: only in migrations",
      "grants on view public.note_report: only in schemas",
      "table public.notes: only in migrations",
      "view public.note_report: only in schemas",
    ]);
  });

  it("reports table drift in columns, constraints, indexes and row level security", async () => {
    const problems = await parity(
      `create table public.notes (
         id bigint generated always as identity,
         kind text default 'call',
         body text not null,
         extra text,
         constraint notes_kind_check check (kind <> '')
       );
       create index notes_kind_idx on public.notes (kind);
       alter table public.notes enable row level security;`,
      `create table public.notes (
         id bigint generated by default as identity,
         kind text default 'email',
         body varchar(20),
         constraint notes_kind_check check (kind <> 'x')
       );
       create index notes_kind_idx on public.notes (kind, id);`,
    );

    expect(problems).toEqual([
      "table public.notes, column body: [text not null] in migrations, [character varying(20)] in schemas",
      "table public.notes, column extra: [text] in migrations, [nothing] in schemas",
      "table public.notes, column id: [bigint not null generated always as identity] in migrations, [bigint not null generated by default as identity] in schemas",
      "table public.notes, column kind: [text default 'call'::text] in migrations, [text default 'email'::text] in schemas",
      "table public.notes, constraint notes_kind_check: [CHECK ((kind <> ''::text))] in migrations, [CHECK ((kind <> 'x'::text))] in schemas",
      "table public.notes, index notes_kind_idx: [CREATE INDEX notes_kind_idx ON public.notes USING btree (kind)] in migrations, [CREATE INDEX notes_kind_idx ON public.notes USING btree (kind, id)] in schemas",
      "table public.notes, row level security: [enabled] in migrations, [disabled] in schemas",
    ]);
  });

  it("reports view drift in column order, options and definition", async () => {
    const problems = await parity(
      `${NOTES} create view public.note_report with (security_invoker = on) as select id, body from public.notes;`,
      `${NOTES} create view public.note_report as select body, id from public.notes;`,
    );

    expect(problems).toEqual([
      "view public.note_report, columns: [id bigint, body text] in migrations, [body text, id bigint] in schemas",
      "view public.note_report, definition: differs",
      "view public.note_report, options: [security_invoker=on] in migrations, [nothing] in schemas",
    ]);
  });

  it("reports function drift in signature, attributes and body", async () => {
    const problems = await parity(
      `create function public.label(note text, size integer default 1) returns text
         language sql stable strict security definer set search_path to '' as $$ select note $$;
       create function public.total(amount integer) returns integer language sql as $$ select 1 $$;`,
      `create function public.label(note text, size integer default 2) returns text
         language plpgsql as $$ begin return 'changed'; end $$;
       create function public.total(amount bigint) returns integer language sql as $$ select 1 $$;`,
    );

    expect(problems).toEqual([
      "function public.label(note text, size integer), arguments: [note text, size integer DEFAULT 1] in migrations, [note text, size integer DEFAULT 2] in schemas",
      "function public.label(note text, size integer), body: [select note] in migrations, [begin return 'changed'; end] in schemas",
      "function public.label(note text, size integer), language: [sql] in migrations, [plpgsql] in schemas",
      "function public.label(note text, size integer), null input: [strict] in migrations, [called] in schemas",
      "function public.label(note text, size integer), security: [definer] in migrations, [invoker] in schemas",
      'function public.label(note text, size integer), settings: [search_path=""] in migrations, [nothing] in schemas',
      "function public.label(note text, size integer), volatility: [stable] in migrations, [volatile] in schemas",
      "function public.total(amount bigint): only in schemas",
      "function public.total(amount integer): only in migrations",
      "grants on function public.total(amount bigint): only in schemas",
      "grants on function public.total(amount integer): only in migrations",
    ]);
  });

  it("reports policy drift in mode, command, roles and expressions", async () => {
    const problems = await parity(
      `${NOTES}
       create policy "Members edit notes" on public.notes for update to authenticated using (id > 0) with check (id > 1);
       create policy "Members read files" on storage.objects for select using (true);`,
      `${NOTES}
       create policy "Members edit notes" on public.notes as restrictive for all to anon, authenticated using (id > 2) with check (id > 3);`,
    );

    expect(problems).toEqual([
      "policy public.notes::Members edit notes, check: [(id > 1)] in migrations, [(id > 3)] in schemas",
      "policy public.notes::Members edit notes, command: [update] in migrations, [all] in schemas",
      "policy public.notes::Members edit notes, mode: [permissive] in migrations, [restrictive] in schemas",
      "policy public.notes::Members edit notes, roles: [authenticated] in migrations, [anon, authenticated] in schemas",
      "policy public.notes::Members edit notes, using: [(id > 0)] in migrations, [(id > 2)] in schemas",
      "policy storage.objects::Members read files: only in migrations",
    ]);
  });

  it("reports trigger drift in definition and enabled state, including on auth.users", async () => {
    const shared = `${NOTES}
      create function public.touch() returns trigger language plpgsql as $$ begin return new; end $$;
      create trigger sync before insert on public.notes for each row execute function public.touch();`;

    const problems = await parity(
      `${shared}
       create trigger touch before update on public.notes for each row execute function public.touch();
       create trigger on_user after insert on auth.users for each row execute function public.touch();`,
      `${shared}
       alter table public.notes disable trigger sync;
       create trigger touch after update on public.notes for each row execute function public.touch();`,
    );

    expect(problems).toEqual([
      "trigger auth.users::on_user: only in migrations",
      "trigger public.notes::sync, firing: [enabled] in migrations, [disabled] in schemas",
      "trigger public.notes::touch, definition: [CREATE TRIGGER touch BEFORE UPDATE ON public.notes FOR EACH ROW EXECUTE FUNCTION public.touch()] in migrations, [CREATE TRIGGER touch AFTER UPDATE ON public.notes FOR EACH ROW EXECUTE FUNCTION public.touch()] in schemas",
    ]);
  });

  it("reports grant drift on schemas, tables, columns, sequences and functions", async () => {
    const shared = `
      create schema crm_private;
      create table public.notes (id bigint, body text);
      create sequence public.note_numbers;
      create function public.label() returns text language sql as $$ select 'a' $$;
      revoke all on public.notes, public.note_numbers from anon, authenticated;`;

    const problems = await parity(
      `${shared}
       grant usage on schema crm_private to authenticated;
       grant select on public.notes to authenticated;
       grant update (body) on public.notes to authenticated;
       grant usage on sequence public.note_numbers to authenticated;
       revoke execute on function public.label() from public;`,
      `${shared}
       grant select, insert on public.notes to authenticated with grant option;`,
    );

    expect(problems).toEqual([
      "grants on function public.label(), public: [nothing] in migrations, [EXECUTE] in schemas",
      "grants on schema crm_private, authenticated: [USAGE] in migrations, [nothing] in schemas",
      "grants on sequence public.note_numbers, authenticated: [USAGE] in migrations, [nothing] in schemas",
      "grants on table public.notes, authenticated on column body: [UPDATE] in migrations, [nothing] in schemas",
      "grants on table public.notes, authenticated: [SELECT] in migrations, [INSERT with grant option, SELECT with grant option] in schemas",
    ]);
  });

  it("names the file whose SQL does not apply", async () => {
    const problems = parity(NOTES, {
      "01_tables.sql": NOTES,
      "04_triggers.sql":
        "alter table public.missing enable row level security;",
    });

    await expect(problems).rejects.toThrow(
      /schemas\/04_triggers\.sql does not apply: relation "public\.missing" does not exist/,
    );
  });
});
