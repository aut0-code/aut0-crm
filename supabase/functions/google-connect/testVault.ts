import type { PGlite } from "@electric-sql/pglite";

export const installTestVault = (database: PGlite) =>
  database.exec(`
    alter table vault.secrets
      alter column id set default gen_random_uuid(),
      add column secret text,
      add unique (name);
    create view vault.decrypted_secrets as
      select id, name, secret, secret as decrypted_secret from vault.secrets;
    create or replace function vault.create_secret(text, text) returns uuid language sql
      as $$ insert into vault.secrets (secret, name) values ($1, $2) returning id $$;
  `);
