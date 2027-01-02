import type {
  DatabaseConnection,
  Driver,
  QueryResult,
} from "../_vendor/esm/kysely.js";
import {
  CompiledQuery,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type Generated,
} from "../_vendor/esm/kysely.js";

export { CompiledQuery };
import { Client } from "../_vendor/esm/postgres.js";

// Database schema types
export interface ContactsTable {
  id: Generated<number>;
  first_name: string | null;
  last_name: string | null;
  gender: string | null;
  title: string | null;
  email_jsonb: unknown | null; // JSONB array
  phone_jsonb: unknown | null; // JSONB array
  background: string | null;
  avatar: unknown | null; // JSONB
  first_seen: Date | null;
  last_seen: Date | null;
  has_newsletter: boolean | null;
  status: string | null;
  tags: Array<number | bigint> | null;
  company_id: number | null;
  sales_id: number | null;
  linkedin_url: string | null;
}

interface ContactSourcesTable {
  source: string;
  source_id: string;
  contact_id: number;
}

interface TasksTable {
  id: Generated<number>;
  contact_id: number;
  type: string | null;
  text: string | null;
  due_date: Date;
  done_date: Date | null;
  sales_id: number | null;
}

interface ContactNotesTable {
  id: Generated<number>;
  contact_id: number;
  text: string | null;
  date: Date | null;
  sales_id: number | null;
  status: string | null;
  attachments: unknown[] | null; // JSONB array
}

interface DealsTable {
  id: Generated<number>;
  name: string;
  company_id: number | null;
  contact_ids: Array<number | bigint>;
  categories: string[] | null;
  stage: string;
  description: string | null;
  amount: number | null;
  created_at: Date;
  updated_at: Date;
  archived_at: Date | null;
  expected_closing_date: Date | null;
  sales_id: number | null;
  index: number | null;
}

interface Database {
  contacts: ContactsTable;
  contact_sources: ContactSourcesTable;
  tasks: TasksTable;
  contact_notes: ContactNotesTable;
  deals: DealsTable;
}

/**
 * Deno Postgres driver for Kysely. It shares one client, which connects on
 * first use. The vendored `Pool` is not used: it loses its client when a
 * connection fails, so every later query waits forever.
 */
class DenoPostgresDriver implements Driver {
  private client: Client;
  private lastRelease: Promise<void> = Promise.resolve();

  constructor(client: Client) {
    this.client = client;
  }

  async init(): Promise<void> {
    // The client connects when a query first acquires it
  }

  async acquireConnection(): Promise<DatabaseConnection> {
    const previousRelease = this.lastRelease;
    let release = () => {};
    this.lastRelease = new Promise((resolve) => {
      release = resolve;
    });
    await previousRelease;

    try {
      await this.client.connect();
    } catch (error) {
      release();
      throw error;
    }
    return new DenoPostgresConnection(this.client, release);
  }

  async beginTransaction(connection: DatabaseConnection): Promise<void> {
    await connection.executeQuery(CompiledQuery.raw("begin"));
  }

  async commitTransaction(connection: DatabaseConnection): Promise<void> {
    await connection.executeQuery(CompiledQuery.raw("commit"));
  }

  async rollbackTransaction(connection: DatabaseConnection): Promise<void> {
    await connection.executeQuery(CompiledQuery.raw("rollback"));
  }

  async releaseConnection(connection: DatabaseConnection): Promise<void> {
    (connection as DenoPostgresConnection).release();
  }

  async destroy(): Promise<void> {
    await this.client.end();
  }
}

class DenoPostgresConnection implements DatabaseConnection {
  private client: Client;
  readonly release: () => void;

  constructor(client: Client, release: () => void) {
    this.client = client;
    this.release = release;
  }

  async executeQuery<O>(compiledQuery: CompiledQuery): Promise<QueryResult<O>> {
    const result = await this.client.queryObject<O>({
      text: compiledQuery.sql,
      args: compiledQuery.parameters as unknown[],
    });

    if (
      result.command === "INSERT" ||
      result.command === "UPDATE" ||
      result.command === "DELETE"
    ) {
      return {
        numAffectedRows: BigInt(result.rowCount ?? 0),
        rows: result.rows ?? [],
      };
    }

    return {
      rows: result.rows ?? [],
    };
  }

  streamQuery<O>(
    _compiledQuery: CompiledQuery,
    _chunkSize?: number,
  ): AsyncIterableIterator<QueryResult<O>> {
    throw new Error("Deno Postgres driver does not support streaming");
  }
}

// Use SUPABASE_DB_URL if available (production), otherwise fall back to local dev connection string
const connectionString =
  Deno.env.get("SUPABASE_DB_URL") ||
  "postgresql://postgres:postgres@db:5432/postgres";

const client = new Client(connectionString);

// Create and export Kysely instance
export const db = new Kysely<Database>({
  dialect: {
    createAdapter: () => new PostgresAdapter(),
    createDriver: () => new DenoPostgresDriver(client),
    createIntrospector: (db: Kysely<any>) => new PostgresIntrospector(db),
    createQueryCompiler: () => new PostgresQueryCompiler(),
  },
});
