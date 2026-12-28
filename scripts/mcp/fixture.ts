import type { SourceEdit } from "./localServer.ts";

export const GROK = "00000000-0000-4000-8000-000000000001";
export const CLAUDE = "00000000-0000-4000-8000-000000000002";
export const APPROVER = "00000000-0000-4000-8000-000000000003";

export const FIRST_DOCTOR = "first.doctor@example.invalid";
export const SECOND_DOCTOR = "second.doctor@example.invalid";
export const OFFICE = "office@example.invalid";

export const FIXTURE = `
  alter table auth.users
    add column raw_app_meta_data jsonb,
    add column banned_until timestamptz,
    add column deleted_at timestamptz;
  insert into auth.users (id, email, is_sso_user, raw_app_meta_data) values
    ('${GROK}', 'grok@example.invalid', false,
      '{"crm_role":"agent","crm_agent_id":"synthetic-grok","crm_scopes":["crm:read","crm:edit"]}'),
    ('${CLAUDE}', 'claude@example.invalid', true,
      '{"crm_role":"agent","crm_agent_id":"synthetic-claude","crm_scopes":["crm:read"]}'),
    ('${APPROVER}', 'approver@example.invalid', true, '{"crm_role":"approver"}');
  insert into public.companies (id, name) values
    (901, '[TEST] RCM Firm'), (902, '[TEST] Group Practice'), (903, '[TEST] Solo Practice');
  insert into public.rcm_practice_links (rcm_company_id, practice_company_id)
    values (901, 902), (901, 903);
  insert into public.contacts (id, first_name, last_name, company_id) values
    (911, '[TEST] First', 'Doctor', 902),
    (912, '[TEST] Second', 'Doctor', 902),
    (913, '[TEST] Solo', 'Doctor', 903);
  insert into public.contact_channels (contact_id, company_id, kind, value) values
    (911, null, 'email', '${FIRST_DOCTOR}'),
    (912, null, 'email', '${SECOND_DOCTOR}'),
    (null, 902, 'email', '${OFFICE}');
`;

export const CONTROLS: Record<string, SourceEdit | { sql: string }> = {
  "retry-key": {
    file: "tools/manageOpportunity.ts",
    from: "commandOf(operation, request_key, userId)",
    to: "commandOf(operation, crypto.randomUUID(), userId)",
  },
  "read-scope": {
    file: "registry.ts",
    from: "tools.filter(({ action }) => permissions[action])",
    to: "[...tools]",
  },
  "approver-check": {
    sql: `
      create or replace function crm_private.assert_outreach_decider(
        p_draft_id bigint, out user_id uuid, out sales_id bigint
      ) language sql stable set search_path = '' as $$
        select auth.uid(), id from public.sales where user_id = auth.uid()
      $$;`,
  },
};
