describe("the shared database pool", () => {
  const connect = vi.fn();

  beforeEach(() => {
    class ConnectionRefused extends Error {}
    connect.mockRejectedValue(new ConnectionRefused("Connection refused"));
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
    const { CompiledQuery, db } = await import("./db.ts");
    await new Promise((resolve) => setTimeout(resolve));
    const attemptsAtImport = connect.mock.calls.length;

    const firstQuery = db.executeQuery(CompiledQuery.raw("select 1"));

    await expect(firstQuery).rejects.toThrow("Connection refused");
    expect(attemptsAtImport).toBe(0);
    expect(connect).toHaveBeenCalledTimes(1);
  });
});
