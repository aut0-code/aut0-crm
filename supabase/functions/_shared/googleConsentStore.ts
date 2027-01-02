import { sql } from "../_vendor/esm/kysely.js";
import { db } from "./db.ts";
import type {
  GoogleConnectionRecord,
  GoogleConsentStore,
  GoogleConsentTransaction,
  RestrictedKind,
} from "./googleConsent.ts";

const secretPrefix = (kind: RestrictedKind) => `crm_google_${kind}:`;

// A deleted owner took the registry row along, and must not block a disconnect.
const recordAccount = (connection: GoogleConnectionRecord) => {
  const { accountId, accountEmail, ownerSaleId, status } = connection;
  const isConnected = status === "connected";
  return sql`
    select crm_private.record_google_account(
      ${accountId}, ${accountEmail}, ${ownerSaleId},
      ${isConnected ? connection.scopes : []}, ${status},
      ${connection.connectedAt},
      ${status === "disconnected" ? connection.disconnectedAt : null}
    )
    where ${isConnected}::boolean or exists (
      select 1 from public.crm_google_accounts where account_id = ${accountId}
    )
  `;
};

type Transaction = Parameters<
  Parameters<ReturnType<typeof db.transaction>["execute"]>[0]
>[0];

const createConsentTransaction = (
  trx: Transaction,
): GoogleConsentTransaction => {
  const remove = async (kind: RestrictedKind, key: string) => {
    await sql`delete from vault.secrets where name = ${secretPrefix(kind) + key}`.execute(
      trx,
    );
  };
  return {
    async get(kind, key) {
      const { rows } = await sql<{ value: string }>`
        select decrypted_secret as value from vault.decrypted_secrets
        where name = ${secretPrefix(kind) + key}
      `.execute(trx);
      return rows[0] ? JSON.parse(rows[0].value) : null;
    },
    async list(kind) {
      const prefix = secretPrefix(kind);
      const { rows } = await sql<{ name: string; value: string }>`
        select name, decrypted_secret as value from vault.decrypted_secrets
        where starts_with(name, ${prefix})
        order by name
      `.execute(trx);
      return rows.map(({ name, value }) => ({
        key: name.slice(prefix.length),
        value: JSON.parse(value),
      }));
    },
    async put(kind, key, value) {
      await remove(kind, key);
      await sql`select vault.create_secret(${JSON.stringify(value)}, ${secretPrefix(kind) + key})`.execute(
        trx,
      );
      if (kind !== "connection") return;
      const connection = value as GoogleConnectionRecord;
      if (connection.ownerSaleId !== undefined) {
        await recordAccount(connection).execute(trx);
      }
    },
    delete: remove,
    async ownedAddresses(saleId) {
      const { rows } = await sql<{ email: string }>`
        select lower(btrim(address.email)) as email
        from public.sales as sale
        cross join lateral (
          select sale.email::text
          union all
          select jsonb_array_elements_text(sale.secondary_emails)
        ) as address(email)
        where sale.id = ${saleId} and not sale.disabled
      `.execute(trx);
      return rows.map(({ email }) => email);
    },
    async ownerNames(saleIds) {
      const { rows } = await sql<{ id: number | bigint; name: string }>`
        select id, concat_ws(' ', first_name, last_name) as name
        from public.sales where id = any(${saleIds}::bigint[])
      `.execute(trx);
      return new Map(rows.map(({ id, name }) => [Number(id), name]));
    },
  };
};

const acquireConsentLock = (trx: Transaction) =>
  sql`select pg_advisory_xact_lock(hashtext('crm_google_consent'))`.execute(
    trx,
  );

/** No holder of the consent lock waits for a refresh lock, so they cannot deadlock. */
export const createVaultConsentStore = (): GoogleConsentStore => ({
  transact: (work) =>
    db.transaction().execute(async (trx) => {
      await acquireConsentLock(trx);
      return work(createConsentTransaction(trx));
    }),
  refreshUnderLock: (accountId, work) =>
    db.transaction().execute(async (trx) => {
      await sql`select pg_advisory_xact_lock(hashtext(${`crm_google_refresh:${accountId}`}::text))`.execute(
        trx,
      );
      const tx = createConsentTransaction(trx);
      return work({
        read: tx,
        withConsentLock: async (locked) => {
          await acquireConsentLock(trx);
          return locked(tx);
        },
      });
    }),
});
