import { execFileSync } from "node:child_process";
import type { Member } from "./approvals";

const CONNECT_INBOX = `
  insert into public.crm_google_accounts
    (account_id, account_email, owner_sales_id, capabilities, status, connected_at, fixture_run_id)
  select encode(sha256(convert_to(email, 'UTF8')), 'hex'), email, id,
    '{https://www.googleapis.com/auth/gmail.send}', 'connected', now(), fixture_run_id
  from public.sales where email = :'email'
  returning account_id;
`;

// Revisions are immutable and keep their inbox, and with it every member, from being deleted.
const REMOVE_INBOX = `
  begin;
  alter table public.crm_outreach_draft_revisions disable trigger user;
  update public.crm_outreach_draft_revisions set sender_account_id = null
  where sender_account_id = encode(sha256(convert_to(:'email', 'UTF8')), 'hex');
  alter table public.crm_outreach_draft_revisions enable trigger user;
  delete from public.crm_google_accounts where account_email = :'email';
  commit;
`;

const runAsOwner = (sql: string, { email }: Member) => {
  const { hostname, port } = new URL(
    process.env.VITE_SUPABASE_URL ?? "http://127.0.0.1:54341",
  );
  if (!["127.0.0.1", "localhost"].includes(hostname)) {
    throw new Error("Synthetic inboxes only exist in a loopback Supabase");
  }
  // Same slots as scripts/factory-setup.sh
  const laneSlot = (Number(port) - 54341) / 20;
  const container = `supabase_db_atomic-crm-e2e${laneSlot === 0 ? "" : `-lane-${laneSlot}`}`;
  return execFileSync(
    "docker",
    [
      ...["exec", "-i", container, "psql", "-U", "postgres", "-qtA"],
      ...["-v", "ON_ERROR_STOP=1", "-v", `email=${email}`],
    ],
    { input: sql, encoding: "utf8" },
  ).trim();
};

export const connectInbox = (member: Member): string =>
  runAsOwner(CONNECT_INBOX, member);

export const removeInbox = (member: Member): string =>
  runAsOwner(REMOVE_INBOX, member);
