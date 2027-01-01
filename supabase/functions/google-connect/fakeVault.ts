type FakeTransaction = {
  secrets: Map<string, string> | null;
  releases: (() => void)[];
};

const CONSENT_LOCK = "crm_google_consent";
const CONNECTION = "connection";

export const createFakeVault = () => {
  const vault = {
    secrets: new Map<string, string>(),
    statements: [] as string[],
    failOn: null as string | null,
    /** The deployed pool has one connection per function instance. */
    hasOneConnection: false,
  };
  const lockQueues = new Map<string, Promise<void>>();

  const acquire = async (key: string, trx: FakeTransaction) => {
    const earlier = lockQueues.get(key);
    const { promise, resolve } = Promise.withResolvers<void>();
    lockQueues.set(key, promise);
    trx.releases.push(resolve);
    await earlier;
  };

  const runSql = async (
    query: string,
    values: string[],
    trx: FakeTransaction,
  ) => {
    if (query.includes("crm_private.record_google_account")) {
      return { rows: [] };
    }
    vault.statements.push(query);
    if (vault.failOn && query.includes(vault.failOn)) {
      throw new Error(`permission denied near ${values.join(" ")}`);
    }
    if (query.includes("pg_advisory_xact_lock")) {
      const isConsentLock = query.includes(CONSENT_LOCK);
      await acquire(isConsentLock ? CONSENT_LOCK : values[0], trx);
      if (isConsentLock) trx.secrets = new Map(vault.secrets);
      return { rows: [] };
    }
    if (query.includes("from vault.decrypted_secrets")) {
      const isMatch = query.includes("starts_with")
        ? (name: string) => name.startsWith(values[0])
        : (name: string) => name === values[0];
      const rows = [...(trx.secrets ?? vault.secrets)]
        .filter(([name]) => isMatch(name))
        .map(([name, value]) => ({ name, value }));
      return { rows };
    }
    if (query.includes("from public.sales")) return { rows: [] };

    if (!trx.secrets) throw new Error("Vault write without the consent lock");
    if (query.includes("delete from vault.secrets")) {
      trx.secrets.delete(values[0]);
      return { rows: [] };
    }
    if (query.includes("vault.create_secret")) {
      const [secret, name] = values;
      if (trx.secrets.has(name)) throw new Error("duplicate secret name");
      trx.secrets.set(name, secret);
      return { rows: [] };
    }
    throw new Error(`Unexpected SQL: ${query}`);
  };

  return {
    vault,
    readVault: (kind: "state" | "connection" | "credential") =>
      [...vault.secrets]
        .filter(([name]) => name.startsWith(`crm_google_${kind}:`))
        .map(([, value]) => JSON.parse(value)),
    reset: () => {
      vault.secrets = new Map();
      vault.statements = [];
      vault.failOn = null;
      vault.hasOneConnection = false;
      lockQueues.clear();
    },
    kyselyModule: {
      sql: (strings: TemplateStringsArray, ...values: string[]) => ({
        execute: (trx: FakeTransaction) =>
          runSql(strings.join("$"), values, trx),
      }),
    },
    dbModule: {
      db: {
        transaction: () => ({
          execute: async <T>(work: (trx: FakeTransaction) => Promise<T>) => {
            const trx: FakeTransaction = { secrets: null, releases: [] };
            try {
              if (vault.hasOneConnection) await acquire(CONNECTION, trx);
              const result = await work(trx);
              if (trx.secrets) vault.secrets = trx.secrets;
              return result;
            } finally {
              trx.releases.forEach((release) => release());
            }
          },
        }),
      },
    },
  };
};
