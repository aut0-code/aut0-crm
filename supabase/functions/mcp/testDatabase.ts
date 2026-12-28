// In-process Postgres with the real migrations, so tests run a tool's SQL under
// the real views, grants and RLS policies.

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { citext } from "@electric-sql/pglite/contrib/citext";
import { unaccent } from "@electric-sql/pglite/contrib/unaccent";
import type { SqlPool } from "./rlsPostgres.ts";

// Extensions that PGlite does not have. The migrations only call them from
// function bodies.
const MISSING_EXTENSIONS =
  /create extension if not exists "?(http|pgjwt|pg_net)"?[^;]*;/gi;

const MIGRATIONS = path.resolve(import.meta.dirname, "../../migrations");

const SUPABASE_STUBS = `
  create role anon;
  create role authenticated;
  create role service_role bypassrls;
  create schema auth;
  create schema extensions;
  create schema storage;
  create schema vault;
  create table auth.users (
    id uuid primary key,
    email text,
    is_sso_user boolean not null default false,
    raw_user_meta_data jsonb
  );
  create function auth.jwt() returns jsonb language sql stable
    as $$ select nullif(current_setting('request.jwt.claims', true), '')::jsonb $$;
  create function auth.uid() returns uuid language sql stable
    as $$ select (auth.jwt() ->> 'sub')::uuid $$;
  create table storage.buckets (
    id text primary key,
    name text,
    public boolean,
    file_size_limit bigint,
    allowed_mime_types text[]
  );
  create table storage.objects (id uuid, bucket_id text, name text);
  alter table storage.objects enable row level security;
  create table vault.secrets (id uuid, name text);
  create function vault.create_secret(text, text) returns uuid language sql
    as $$ select null::uuid $$;
  grant usage on schema auth, public to anon, authenticated, service_role;
  alter default privileges in schema public
    grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public
    grant all on functions to anon, authenticated, service_role;
`;

export async function createTestDatabase(): Promise<PGlite> {
  const database = new PGlite({ extensions: { citext, unaccent } });
  await database.exec(SUPABASE_STUBS);
  for (const file of readdirSync(MIGRATIONS).sort()) {
    const sql = readFileSync(path.join(MIGRATIONS, file), "utf8");
    await database.exec(sql.replace(MISSING_EXTENSIONS, ""));
  }
  return database;
}

export function poolOf(database: PGlite): SqlPool {
  return {
    connect: async () => ({
      query: (statement, params) =>
        typeof statement === "string"
          ? database.query(statement, params)
          : database.query(statement.text, statement.values),
      release: () => {},
    }),
  };
}
