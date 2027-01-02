import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { citext } from "@electric-sql/pglite/contrib/citext";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { unaccent } from "@electric-sql/pglite/contrib/unaccent";

const IDENT = String.raw`(?:"[^"]+"|[A-Za-z_][\w$]*)`;
const QUALIFIED = String.raw`(?:${IDENT}\.)?${IDENT}`;

const CREATE_TABLE = new RegExp(
  String.raw`create\s+table\s+(?:if\s+not\s+exists\s+)?(${QUALIFIED})`,
  "gi",
);
const DROP_TABLE = new RegExp(
  String.raw`drop\s+table\s+(?:if\s+exists\s+)?(${QUALIFIED})`,
  "gi",
);
const RENAME_TABLE = new RegExp(
  String.raw`alter\s+table\s+(?:if\s+exists\s+)?(${QUALIFIED})\s+rename\s+to\s+(${IDENT})`,
  "gi",
);
const CREATE_VIEW = new RegExp(
  String.raw`create\s+(?:or\s+replace\s+)?view\s+(${QUALIFIED})`,
  "gi",
);
const DROP_VIEW = new RegExp(
  String.raw`drop\s+view\s+(?:if\s+exists\s+)?(${QUALIFIED})`,
  "gi",
);
const CREATE_FUNCTION = new RegExp(
  String.raw`create\s+(?:or\s+replace\s+)?function\s+(${QUALIFIED})\s*\(`,
  "gi",
);
const FUNCTION_RETURN = new RegExp(
  String.raw`\breturns\s+(?:setof\s+)?(${QUALIFIED})`,
  "i",
);
const DROP_FUNCTION = new RegExp(
  String.raw`drop\s+function\s+(?:if\s+exists\s+)?(${QUALIFIED})`,
  "gi",
);
const CREATE_POLICY = new RegExp(
  String.raw`create\s+policy\s+("[^"]+"|${IDENT})\s+on\s+(${QUALIFIED})`,
  "gi",
);
const DROP_POLICY = new RegExp(
  String.raw`drop\s+policy\s+(?:if\s+exists\s+)?("[^"]+"|${IDENT})\s+on\s+(${QUALIFIED})`,
  "gi",
);

const RENAME_POLICY = new RegExp(
  String.raw`alter\s+policy\s+(${IDENT})\s+on\s+(${QUALIFIED})\s+rename\s+to\s+(${IDENT})`,
  "gi",
);
const QUOTED_OR_COMMENT = /('(?:[^']|'')*'|"[^"]*")|--[^\n]*|\/\*[\s\S]*?\*\//g;

const normalize = (name: string) => {
  const cleaned = name.replaceAll('"', "").toLowerCase();
  return cleaned.includes(".") ? cleaned : `public.${cleaned}`;
};

const policyKey = (name: string, table: string) =>
  `${name.replaceAll('"', "")} on ${normalize(table)}`;

const collect = (sql: string, pattern: RegExp) =>
  [...sql.matchAll(pattern)].map((match) => normalize(match[1]));

const withoutComments = (sql: string) =>
  sql.replace(QUOTED_OR_COMMENT, (_match, quoted?: string) => quoted ?? " ");

const readSqlDir = (dir: string) =>
  readdirSync(dir)
    .filter((name) => name.endsWith(".sql"))
    .sort()
    .map((name) => ({
      name,
      sql: readFileSync(path.join(dir, name), "utf8"),
    }));

const readDeclarations = (dir: string) =>
  readSqlDir(dir).map(({ name, sql }) => ({ name, sql: withoutComments(sql) }));

type Live = Map<string, string>;

interface Inventory {
  tables: Live;
  views: Live;
  functions: Live;
  policies: Live;
}

type Step = (live: Inventory, match: RegExpMatchArray, file: string) => void;

const rename = (live: Live, from: string, to: string) => {
  const file = live.get(from);
  if (file === undefined) return;
  live.delete(from);
  live.set(to, file);
};

const policiesOn = (policies: Live, table: string) =>
  [...policies.keys()].filter((key) => key.endsWith(` on ${table}`));

const STEPS: [pattern: RegExp, step: Step][] = [
  [
    CREATE_TABLE,
    (live, [, name], file) => live.tables.set(normalize(name), file),
  ],
  [
    CREATE_VIEW,
    (live, [, name], file) => live.views.set(normalize(name), file),
  ],
  [
    CREATE_FUNCTION,
    (live, [, name], file) => live.functions.set(normalize(name), file),
  ],
  [
    CREATE_POLICY,
    (live, [, name, table], file) =>
      live.policies.set(policyKey(name, table), file),
  ],
  [
    DROP_TABLE,
    (live, [, name]) => {
      const table = normalize(name);
      live.tables.delete(table);
      for (const key of policiesOn(live.policies, table)) {
        live.policies.delete(key);
      }
    },
  ],
  [DROP_VIEW, (live, [, name]) => live.views.delete(normalize(name))],
  [DROP_FUNCTION, (live, [, name]) => live.functions.delete(normalize(name))],
  [
    DROP_POLICY,
    (live, [, name, table]) => live.policies.delete(policyKey(name, table)),
  ],
  [
    RENAME_TABLE,
    (live, [, name, renamed]) => {
      const from = normalize(name);
      const to = normalize(`${from.split(".")[0]}.${renamed}`);
      rename(live.tables, from, to);
      for (const key of policiesOn(live.policies, from)) {
        rename(live.policies, key, `${key.slice(0, -from.length)}${to}`);
      }
    },
  ],
  [
    RENAME_POLICY,
    (live, [, name, table, renamed]) =>
      rename(live.policies, policyKey(name, table), policyKey(renamed, table)),
  ],
];

const migrationInventory = (migrationsDir: string): Inventory => {
  const live: Inventory = {
    tables: new Map(),
    views: new Map(),
    functions: new Map(),
    policies: new Map(),
  };
  for (const { name: file, sql } of readDeclarations(migrationsDir)) {
    const statements = STEPS.flatMap(([pattern, step]) =>
      [...sql.matchAll(pattern)].map((match) => ({ match, step })),
    ).sort((left, right) => left.match.index - right.match.index);
    for (const { match, step } of statements) step(live, match, file);
  }
  return live;
};

export const schemaInventoryProblems = (
  migrationsDir: string,
  schemasDir: string,
): string[] => {
  const live = migrationInventory(migrationsDir);
  const schemas = readDeclarations(schemasDir);
  const schemaSql = schemas.map(({ sql }) => sql).join("\n");
  const schemaViews = new Set(collect(schemaSql, CREATE_VIEW));
  const schemaPolicies = new Set(
    [...schemaSql.matchAll(CREATE_POLICY)].map((match) =>
      policyKey(match[1], match[2]),
    ),
  );

  const missing = (
    kind: string,
    created: Live,
    declared: Set<string>,
    schemaFile: string,
  ) =>
    [...created.entries()]
      .sort()
      .filter(([name]) => !declared.has(name) && !name.startsWith("pg_temp."))
      .map(
        ([name, file]) =>
          `Declare ${kind} ${name} in supabase/schemas/${schemaFile}. Last created in supabase/migrations/${file}.`,
      );

  return [
    ...missing(
      "table",
      live.tables,
      new Set(collect(schemaSql, CREATE_TABLE)),
      "01_tables.sql",
    ),
    ...missing("view", live.views, schemaViews, "03_views.sql"),
    ...missing(
      "function",
      live.functions,
      new Set(collect(schemaSql, CREATE_FUNCTION)),
      "02_functions.sql",
    ),
    ...missing("policy", live.policies, schemaPolicies, "05_policies.sql"),
    ...viewReturnOrderProblems(schemas, schemaViews),
  ];
};

const viewReturnOrderProblems = (
  schemas: { sql: string }[],
  schemaViews: Set<string>,
): string[] => {
  const createdViews = new Set<string>();
  const problems: string[] = [];

  for (const { sql } of schemas) {
    const events: {
      index: number;
      kind: "view" | "function";
      name: string;
      returns?: string;
    }[] = [];
    for (const match of sql.matchAll(CREATE_VIEW)) {
      events.push({
        index: match.index,
        kind: "view",
        name: normalize(match[1]),
      });
    }
    for (const match of sql.matchAll(CREATE_FUNCTION)) {
      const start = match.index;
      const returned = sql.slice(start).match(FUNCTION_RETURN)?.[1];
      events.push({
        index: start,
        kind: "function",
        name: normalize(match[1]),
        returns: returned ? normalize(returned) : undefined,
      });
    }
    events.sort((left, right) => left.index - right.index);
    for (const event of events) {
      if (event.kind === "view") {
        createdViews.add(event.name);
        continue;
      }
      if (
        event.returns &&
        schemaViews.has(event.returns) &&
        !createdViews.has(event.returns)
      ) {
        problems.push(
          `Create view ${event.returns} before function ${event.name}. supabase/schemas files load in filename order, and the function returns that view.`,
        );
      }
    }
  }

  return problems;
};

const MISSING_EXTENSIONS =
  /create extension if not exists "?(http|pgjwt|pg_net|supabase_vault)"?[^;]*;/gi;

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
    deleted_at timestamptz,
    banned_until timestamptz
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
  create view vault.decrypted_secrets as
    select id, name, null::text as decrypted_secret from vault.secrets;
  create function vault.create_secret(text, text) returns uuid language sql
    as $$ select null::uuid $$;
  grant usage on schema auth, extensions, public to anon, authenticated, service_role;
  grant usage on schema auth to supabase_auth_admin;
  grant all on all tables in schema auth to supabase_auth_admin;
  alter default privileges in schema public
    grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public
    grant all on sequences to anon, authenticated, service_role;
  alter default privileges in schema public
    grant all on functions to anon, authenticated, service_role;
`;

const CRM_SCHEMAS = "('public', 'crm_private', 'private')";

const CATALOG_QUERIES = {
  table: `
    with tables as (
      select c.*, n.nspname || '.' || c.relname as object
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where c.relkind in ('r', 'p') and n.nspname in ${CRM_SCHEMAS}
    )
    select object, 'row level security' as attribute,
      case when relrowsecurity then 'enabled' else 'disabled' end
        || case when relforcerowsecurity then ', forced' else '' end as value
    from tables
    union all
    select object, 'column ' || a.attname, concat_ws(' ',
      format_type(a.atttypid, a.atttypmod),
      case when a.attnotnull then 'not null' end,
      case a.attidentity
        when 'a' then 'generated always as identity'
        when 'd' then 'generated by default as identity' end,
      case when a.attgenerated = '' then 'default ' || pg_get_expr(d.adbin, d.adrelid)
        else 'generated always as (' || pg_get_expr(d.adbin, d.adrelid) || ')' end)
    from tables t
    join pg_attribute a on a.attrelid = t.oid and a.attnum > 0 and not a.attisdropped
    left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
    union all
    select object, 'constraint ' || con.conname, pg_get_constraintdef(con.oid)
    from tables t join pg_constraint con on con.conrelid = t.oid
    union all
    select object, 'index ' || ic.relname, pg_get_indexdef(i.indexrelid)
    from tables t
    join pg_index i on i.indrelid = t.oid
    join pg_class ic on ic.oid = i.indexrelid
    where not exists (
      select from pg_constraint con
      where con.conindid = i.indexrelid and con.conrelid = i.indrelid
    )`,
  view: `
    select n.nspname || '.' || c.relname as object, v.attribute, v.value
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    cross join lateral (values
      ('columns', (
        select string_agg(a.attname || ' ' || format_type(a.atttypid, a.atttypmod), ', ' order by a.attnum)
        from pg_attribute a
        where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped)),
      ('options', (select string_agg(o, ', ' order by o) from unnest(c.reloptions) o)),
      ('definition', pg_get_viewdef(c.oid, true))
    ) v (attribute, value)
    where c.relkind = 'v' and n.nspname in ${CRM_SCHEMAS}`,
  function: `
    select n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' as object,
      v.attribute, v.value
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    join pg_language l on l.oid = p.prolang
    cross join lateral (values
      ('kind', case p.prokind
        when 'f' then 'function' when 'p' then 'procedure'
        when 'a' then 'aggregate' when 'w' then 'window' end),
      ('arguments', pg_get_function_arguments(p.oid)),
      ('result', pg_get_function_result(p.oid)),
      ('volatility', case p.provolatile
        when 'i' then 'immutable' when 's' then 'stable' when 'v' then 'volatile' end),
      ('security', case when p.prosecdef then 'definer' else 'invoker' end),
      ('null input', case when p.proisstrict then 'strict' else 'called' end),
      ('settings', (select string_agg(c, ', ' order by c) from unnest(p.proconfig) c)),
      ('language', l.lanname),
      ('body', coalesce(pg_get_function_sqlbody(p.oid), p.prosrc))
    ) v (attribute, value)
    where n.nspname in ${CRM_SCHEMAS}
      and not exists (
        select from pg_depend d
        where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e'
      )`,
  policy: `
    select n.nspname || '.' || c.relname || '::' || p.polname as object, v.attribute, v.value
    from pg_policy p
    join pg_class c on c.oid = p.polrelid
    join pg_namespace n on n.oid = c.relnamespace
    cross join lateral (values
      ('mode', case when p.polpermissive then 'permissive' else 'restrictive' end),
      ('command', case p.polcmd
        when 'r' then 'select' when 'a' then 'insert' when 'w' then 'update'
        when 'd' then 'delete' when '*' then 'all' end),
      ('roles', (
        select string_agg(coalesce(r.rolname, 'public'), ', ' order by coalesce(r.rolname, 'public'))
        from unnest(p.polroles) as member (oid) left join pg_roles r on r.oid = member.oid)),
      ('using', pg_get_expr(p.polqual, p.polrelid)),
      ('check', pg_get_expr(p.polwithcheck, p.polrelid))
    ) v (attribute, value)
    where n.nspname in ('public', 'crm_private', 'private', 'storage')`,
  trigger: `
    select n.nspname || '.' || c.relname || '::' || t.tgname as object, v.attribute, v.value
    from pg_trigger t
    join pg_class c on c.oid = t.tgrelid
    join pg_namespace n on n.oid = c.relnamespace
    cross join lateral (values
      ('firing', case t.tgenabled
        when 'O' then 'enabled' when 'D' then 'disabled'
        when 'R' then 'replica only' when 'A' then 'always' end),
      ('definition', pg_get_triggerdef(t.oid))
    ) v (attribute, value)
    where not t.tgisinternal
      and n.nspname in ('public', 'crm_private', 'private', 'storage', 'auth')`,
  "grants on": `
    with relations as (
      select c.*, n.nspname || '.' || c.relname as name,
        case c.relkind when 'S' then 'sequence' when 'v' then 'view' else 'table' end as kind
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where c.relkind in ('r', 'p', 'v', 'S') and n.nspname in ${CRM_SCHEMAS}
    ), grantable (object, target, acl) as (
      select 'schema ' || nspname, '', coalesce(nspacl, acldefault('n', nspowner))
      from pg_namespace where nspname in ${CRM_SCHEMAS}
      union all
      select kind || ' ' || name, '',
        coalesce(relacl, acldefault(case kind when 'sequence' then 's' else 'r' end::"char", relowner))
      from relations
      union all
      select r.kind || ' ' || r.name, ' on column ' || a.attname, a.attacl
      from relations r
      join pg_attribute a on a.attrelid = r.oid and a.attnum > 0 and not a.attisdropped
      where a.attacl is not null
      union all
      select 'function ' || n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')',
        '', coalesce(p.proacl, acldefault('f', p.proowner))
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ${CRM_SCHEMAS}
        and not exists (
          select from pg_depend d
          where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e'
        )
    )
    select g.object, grantee.name || g.target as attribute, (
      select string_agg(
        acl.privilege_type || case when acl.is_grantable then ' with grant option' else '' end,
        ', ' order by acl.privilege_type)
      from aclexplode(g.acl) acl left join pg_roles r on r.oid = acl.grantee
      where coalesce(r.rolname, 'public') = grantee.name
    ) as value
    from grantable g
    cross join (values
      ('anon'), ('authenticated'), ('service_role'), ('public'), ('mcp_authenticator')
    ) grantee (name)`,
};

type ObjectClass = keyof typeof CATALOG_QUERIES;
type Attributes = Map<string, string>;
type CatalogSnapshot = Record<ObjectClass, Map<string, Attributes>>;

interface CatalogRow {
  object: string;
  attribute: string;
  value: string | null;
}

const OBJECT_CLASSES = Object.keys(CATALOG_QUERIES) as ObjectClass[];
const PRINT_QUALIFIED_NAMES = "set search_path to ''";
const ABSENT = "nothing";
const MAX_SHOWN_LENGTH = 200;

const snapshotObjects = async (database: PGlite, query: string) => {
  const objects = new Map<string, Attributes>();
  const { rows } = await database.query<CatalogRow>(query);
  for (const { object, attribute, value } of rows) {
    const attributes = objects.get(object) ?? new Map<string, string>();
    attributes.set(attribute, value?.replaceAll("\r\n", "\n").trim() ?? ABSENT);
    objects.set(object, attributes);
  }
  return objects;
};

const catalogSnapshot = async (sqlDir: string): Promise<CatalogSnapshot> => {
  const database = new PGlite({ extensions: { citext, pgcrypto, unaccent } });
  try {
    await database.exec(SUPABASE_STUBS);
    for (const { name, sql } of readSqlDir(sqlDir)) {
      try {
        await database.exec(sql.replace(MISSING_EXTENSIONS, ""));
      } catch (cause) {
        const reason = cause instanceof Error ? cause.message : String(cause);
        throw new Error(
          `${path.join(sqlDir, name)} does not apply: ${reason}`,
          { cause },
        );
      }
    }
    await database.exec(PRINT_QUALIFIED_NAMES);
    const snapshot: Partial<CatalogSnapshot> = {};
    for (const objectClass of OBJECT_CLASSES) {
      snapshot[objectClass] = await snapshotObjects(
        database,
        CATALOG_QUERIES[objectClass],
      );
    }
    return snapshot as CatalogSnapshot;
  } finally {
    await database.close();
  }
};

const isShown = (value: string) =>
  value.length <= MAX_SHOWN_LENGTH && !value.includes("\n");

const attributeProblems = (
  label: string,
  migrated: Attributes,
  declared: Attributes,
): string[] =>
  [...new Set([...migrated.keys(), ...declared.keys()])].flatMap(
    (attribute) => {
      const before = migrated.get(attribute) ?? ABSENT;
      const after = declared.get(attribute) ?? ABSENT;
      if (before === after) return [];
      return isShown(before) && isShown(after)
        ? `${label}, ${attribute}: [${before}] in migrations, [${after}] in schemas`
        : `${label}, ${attribute}: differs`;
    },
  );

export const schemaParityProblems = async (
  migrationsDir: string,
  schemasDir: string,
): Promise<string[]> => {
  const migrations = await catalogSnapshot(migrationsDir);
  const schemas = await catalogSnapshot(schemasDir);

  return OBJECT_CLASSES.flatMap((objectClass) => {
    const migrated = migrations[objectClass];
    const declared = schemas[objectClass];
    return [...new Set([...migrated.keys(), ...declared.keys()])].flatMap(
      (object) => {
        const label = `${objectClass} ${object}`;
        const before = migrated.get(object);
        const after = declared.get(object);
        if (!before) return `${label}: only in schemas`;
        if (!after) return `${label}: only in migrations`;
        return attributeProblems(label, before, after);
      },
    );
  }).sort();
};
