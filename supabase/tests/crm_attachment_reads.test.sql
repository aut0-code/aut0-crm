begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(9);

create function pg_temp.set_auth_jwt(p_uid uuid)
returns void
language plpgsql
as $$
begin
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config(
    'request.jwt.claims',
    json_build_object('sub', p_uid, 'role', 'authenticated')::text,
    true
  );
end;
$$;

create function pg_temp.clear_jwt()
returns void
language plpgsql
as $$
begin
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
end;
$$;

create function pg_temp.attachment_count_as(p_uid uuid)
returns bigint
language plpgsql
as $$
declare
  v_count bigint;
begin
  perform pg_temp.set_auth_jwt(p_uid);
  set local role authenticated;
  select count(*) into v_count
  from storage.objects
  where bucket_id = 'attachments';
  reset role;
  perform pg_temp.clear_jwt();
  return v_count;
end;
$$;

create function pg_temp.fixture_name_as(p_uid uuid)
returns text
language plpgsql
as $$
declare
  v_name text;
begin
  perform pg_temp.set_auth_jwt(p_uid);
  set local role authenticated;
  select name into v_name
  from storage.objects
  where bucket_id = 'attachments'
    and name = 'crm-attachment-reads-fixture.txt';
  reset role;
  perform pg_temp.clear_jwt();
  return v_name;
end;
$$;

create function pg_temp.attachment_count_as_anon()
returns bigint
language plpgsql
as $$
declare
  v_count bigint;
begin
  perform pg_temp.clear_jwt();
  set local role anon;
  select count(*) into v_count
  from storage.objects
  where bucket_id = 'attachments';
  reset role;
  return v_count;
end;
$$;

do $$
declare
  v_admin_uid uuid := '00000000-0000-4000-8000-000000000001';
  v_a_uid uuid := '00000000-0000-4000-8000-000000000002';
  v_b_uid uuid := '00000000-0000-4000-8000-000000000003';
  v_d_uid uuid := '00000000-0000-4000-8000-000000000004';
begin
  insert into auth.users (
    id, instance_id, aud, role, email, raw_user_meta_data,
    created_at, updated_at, is_sso_user
  ) values (
    v_admin_uid, '00000000-0000-0000-0000-000000000000',
    'authenticated', 'authenticated', 'admin@example.test',
    '{"first_name":"Admin","last_name":"Bootstrap"}'::jsonb,
    now(), now(), false
  );

  insert into public.user_invitations (user_id)
  values (v_a_uid), (v_b_uid), (v_d_uid);

  insert into auth.users (
    id, instance_id, aud, role, email, raw_user_meta_data,
    created_at, updated_at, is_sso_user
  ) values
    (
      v_a_uid, '00000000-0000-0000-0000-000000000000',
      'authenticated', 'authenticated', 'teammate-a@example.test',
      '{"first_name":"Teammate","last_name":"Alpha"}'::jsonb,
      now(), now(), false
    ),
    (
      v_b_uid, '00000000-0000-0000-0000-000000000000',
      'authenticated', 'authenticated', 'teammate-b@example.test',
      '{"first_name":"Teammate","last_name":"Beta"}'::jsonb,
      now(), now(), false
    ),
    (
      v_d_uid, '00000000-0000-0000-0000-000000000000',
      'authenticated', 'authenticated', 'disabled-d@example.test',
      '{"first_name":"Disabled","last_name":"Delta"}'::jsonb,
      now(), now(), false
    );

  update public.sales set disabled = true where user_id = v_d_uid;

  insert into storage.objects (bucket_id, name, owner)
  values ('attachments', 'crm-attachment-reads-fixture.txt', v_a_uid);
end;
$$;

select is(
  pg_temp.fixture_name_as(actor.uid),
  'crm-attachment-reads-fixture.txt',
  format('%s lists the attachment name', actor.label)
)
from (
  values
    ('teammate A', '00000000-0000-4000-8000-000000000002'::uuid),
    ('teammate B', '00000000-0000-4000-8000-000000000003'::uuid)
) as actor(label, uid);

select is(
  pg_temp.attachment_count_as(actor.uid),
  0::bigint,
  format('%s lists 0 attachments', actor.label)
)
from (
  values
    ('disabled D', '00000000-0000-4000-8000-000000000004'::uuid),
    ('uninvited U', '00000000-0000-4000-8000-000000000005'::uuid)
) as actor(label, uid);

select is(
  pg_temp.fixture_name_as(actor.uid),
  null::text,
  format('%s cannot look up the attachment by name', actor.label)
)
from (
  values
    ('disabled D', '00000000-0000-4000-8000-000000000004'::uuid),
    ('uninvited U', '00000000-0000-4000-8000-000000000005'::uuid)
) as actor(label, uid);

select is(
  pg_temp.attachment_count_as_anon(),
  0::bigint,
  'anon lists 0 attachments'
);

select ok(
  exists (
    select 1
    from pg_policies
    where schemaname = 'storage'
      and tablename = 'objects'
      and policyname = 'Attachments 1mt4rzk_0'
      and cmd = 'SELECT'
      and roles = array['authenticated']::name[]
      and position('is_active_sale' in qual) > 0
  ),
  'attachments SELECT policy is authenticated-only and requires is_active_sale'
);

select is(
  (
    select count(*)
    from storage.objects
    where bucket_id = 'attachments'
      and name = 'crm-attachment-reads-fixture.txt'
  ),
  1::bigint,
  'postgres check confirms the attachment row exists behind the denied reads'
);

select * from finish();

rollback;
