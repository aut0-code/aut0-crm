const SSL_REQUEST_CODE = 80877103;
const AUTHENTICATION_OK = [82, 0, 0, 0, 8, 0, 0, 0, 0];
const READY_FOR_QUERY = [90, 0, 0, 0, 5, 73];
const SELECT_COMPLETE = [
  ...[67, 0, 0, 0, 13],
  ...new TextEncoder().encode("SELECT 0\0"),
];

/** A Deno.Conn to a Postgres server that answers every query with no rows. */
const openFakeConnection = (queries: string[] = []) => {
  let replies: number[] = [];
  let isDropped = false;
  return {
    drop: () => {
      isDropped = true;
    },
    write: async (bytes: Uint8Array) => {
      const isQuery = bytes[0] === "Q".charCodeAt(0);
      const code = new DataView(bytes.buffer, bytes.byteOffset).getInt32(4);
      if (isQuery) {
        queries.push(new TextDecoder().decode(bytes.subarray(5, -1)));
        replies.push(...SELECT_COMPLETE, ...READY_FOR_QUERY);
      } else if (code === SSL_REQUEST_CODE) replies.push("N".charCodeAt(0));
      else replies.push(...AUTHENTICATION_OK, ...READY_FOR_QUERY);
      return bytes.length;
    },
    read: async (target: Uint8Array) => {
      if (isDropped || replies.length === 0) return null;
      const chunk = replies.slice(0, target.length);
      replies = replies.slice(chunk.length);
      target.set(chunk);
      return chunk.length;
    },
    close: () => {},
  };
};

describe("the shared database connection", () => {
  class ConnectionRefused extends Error {}
  const connect = vi.fn();

  const refuse = async () => {
    throw new ConnectionRefused("Connection refused");
  };

  const loadSelect = async () => {
    const { CompiledQuery, db } = await import("./db.ts");
    return () => db.executeQuery(CompiledQuery.raw("select 1"));
  };

  beforeEach(() => {
    vi.resetModules();
    connect.mockReset().mockImplementation(refuse);
    vi.stubGlobal("Deno", {
      env: {
        get: (name: string) =>
          name === "SUPABASE_DB_URL"
            ? "postgresql://synthetic:synthetic@127.0.0.1:1/postgres"
            : undefined,
      },
      build: { os: "linux" },
      errors: { ConnectionRefused },
      mainModule: "file:///synthetic/index.ts",
      customInspect: Symbol("Deno.customInspect"),
      connect,
    });
  });

  afterEach(() => vi.unstubAllGlobals());

  it("does not connect until the first query", async () => {
    const select = await loadSelect();
    await new Promise((resolve) => setTimeout(resolve));
    const attemptsAtImport = connect.mock.calls.length;

    const firstQuery = select();

    await expect(firstQuery).rejects.toThrow("Connection refused");
    expect(attemptsAtImport).toBe(0);
    expect(connect).toHaveBeenCalledTimes(1);
  });

  it("rejects the queued and the later queries while the database refuses", async () => {
    const select = await loadSelect();

    const queued = [select(), select(), select()];

    for (const query of queued) {
      await expect(query).rejects.toThrow("Connection refused");
    }
    await expect(select()).rejects.toThrow("Connection refused");
  }, 2_000);

  it("connects for the next query once the database accepts again", async () => {
    connect.mockImplementationOnce(refuse).mockImplementation(async () => {
      return openFakeConnection();
    });
    const select = await loadSelect();

    const refused = select();
    const queued = select();

    await expect(refused).rejects.toThrow("Connection refused");
    await expect(queued).resolves.toMatchObject({ rows: [] });
    await expect(select()).resolves.toMatchObject({ rows: [] });
  }, 2_000);

  it("recovers when the database drops the connection and refuses a reconnect", async () => {
    const dropped = openFakeConnection();
    connect
      .mockImplementationOnce(async () => dropped)
      .mockImplementationOnce(refuse)
      .mockImplementation(async () => openFakeConnection());
    const select = await loadSelect();
    await select();
    dropped.drop();

    await expect(select()).rejects.toThrow();
    await expect(select()).rejects.toThrow("Connection refused");

    await expect(select()).resolves.toMatchObject({ rows: [] });
  }, 2_000);

  it("keeps a concurrent query out of an open transaction", async () => {
    const queries: string[] = [];
    connect.mockImplementation(async () => openFakeConnection(queries));
    const { CompiledQuery, db } = await import("./db.ts");

    await Promise.all([
      db.transaction().execute(async (trx) => {
        await trx.executeQuery(CompiledQuery.raw("select 1"));
        await trx.executeQuery(CompiledQuery.raw("select 2"));
      }),
      db.executeQuery(CompiledQuery.raw("select 3")),
    ]);

    expect(queries).toEqual([
      "begin",
      "select 1",
      "select 2",
      "commit",
      "select 3",
    ]);
    expect(connect).toHaveBeenCalledTimes(1);
  });
});
