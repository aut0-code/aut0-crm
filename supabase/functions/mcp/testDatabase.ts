// In-process Postgres with the real migrations, so tests run a tool's SQL under
// the real views, grants and RLS policies.

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { citext } from "@electric-sql/pglite/contrib/citext";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { unaccent } from "@electric-sql/pglite/contrib/unaccent";
import type { CrmTool } from "./registry.ts";
import {
  createRlsPostgres,
  type RlsPostgres,
  type SqlPool,
} from "./rlsPostgres.ts";

// Extensions that PGlite does not have. The migrations only call them from
// function bodies.
const MISSING_EXTENSIONS =
  /create extension if not exists "?(http|pgjwt|pg_net)"?[^;]*;/gi;

const MIGRATIONS = path.resolve(import.meta.dirname, "../../migrations");

const SUPABASE_STUBS = `
  create role anon;
  create role authenticated;
  create role service_role bypassrls;
  create role supabase_auth_admin;
  create schema auth;
  create schema extensions;
  create extension pgcrypto schema extensions;
  create schema storage;
  create schema vault;
  create table auth.users (
    id uuid primary key,
    email text,
    is_sso_user boolean not null default false,
    raw_user_meta_data jsonb,
    raw_app_meta_data jsonb,
    created_at timestamptz,
    banned_until timestamptz,
    deleted_at timestamptz
  );
  create table auth.identities (
    id uuid primary key default gen_random_uuid(),
    provider_id text not null,
    user_id uuid not null references auth.users(id) on delete cascade,
    identity_data jsonb not null,
    provider text not null,
    last_sign_in_at timestamptz,
    created_at timestamptz,
    updated_at timestamptz,
    unique (provider_id, provider)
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
  grant usage on schema auth, extensions, public to anon, authenticated, service_role;
  grant usage on schema auth to supabase_auth_admin;
  grant all on all tables in schema auth to supabase_auth_admin;
  alter default privileges in schema public
    grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public
    grant all on functions to anon, authenticated, service_role;
`;

interface MigrationRange {
  from?: string;
  until?: string;
}

export async function applyMigrations(
  database: PGlite,
  { from, until }: MigrationRange = {},
): Promise<void> {
  const files = readdirSync(MIGRATIONS)
    .sort()
    .filter((file) => (!from || file >= from) && (!until || file < until));
  for (const file of files) {
    const sql = readFileSync(path.join(MIGRATIONS, file), "utf8");
    await database.exec(sql.replace(MISSING_EXTENSIONS, ""));
  }
}

export async function createTestDatabase({
  until,
}: Pick<MigrationRange, "until"> = {}): Promise<PGlite> {
  const database = new PGlite({ extensions: { citext, pgcrypto, unaccent } });
  await database.exec(SUPABASE_STUBS);
  await applyMigrations(database, { until });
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

export interface ToolAnswer<Output> {
  content: { type: "text"; text: string }[];
  structuredContent?: Output;
  isError?: boolean;
}

type ToolCall<Output> = (input: unknown) => Promise<ToolAnswer<Output>>;

export function openTool<Output>(
  tool: CrmTool<never, { postgres: RlsPostgres; userId: string }>,
  pool: SqlPool,
  userId: string,
  claims: Record<string, unknown> = {},
): ToolCall<Output> {
  let call: ToolCall<Output> | undefined;
  const server = {
    registerTool: (
      _name: string,
      config: { inputSchema: { parse: (args: unknown) => unknown } },
      handler: ToolCall<Output>,
    ) => {
      call = async (args) => handler(config.inputSchema.parse(args));
    },
  };
  const postgres = createRlsPostgres(pool, {
    ...claims,
    role: "authenticated",
    sub: userId,
  });
  tool.register(server as never, { postgres, userId });
  if (!call) throw new Error(`${tool.name} was not registered`);
  return call;
}
