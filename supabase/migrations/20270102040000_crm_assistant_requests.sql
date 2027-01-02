create table crm_private.assistant_requests (
  id bigint generated always as identity primary key,
  sales_id bigint not null references public.sales(id) on delete restrict,
  task text not null
    constraint assistant_requests_task_check check (task in ('email_draft', 'meeting_brief', 'reply_suggestion')),
  requested_at timestamptz not null default now(),
  finished_at timestamptz,
  outcome text not null default 'pending'
    constraint assistant_requests_outcome_check check (outcome in (
      'pending',
      'ok',
      'assistant_invalid_input',
      'assistant_timeout',
      'assistant_upstream_error',
      'assistant_refused',
      'assistant_invalid_output',
      'assistant_output_refused'
    )),
  input_tokens integer not null default 0
    constraint assistant_requests_input_tokens_check check (input_tokens >= 0),
  output_tokens integer not null default 0
    constraint assistant_requests_output_tokens_check check (output_tokens >= 0),
  attempts integer not null default 0
    constraint assistant_requests_attempts_check check (attempts >= 0),
  fixture_run_id text references public.fixture_runs(run_id),
  constraint assistant_requests_finished_at_check check (
    (outcome = 'pending') = (finished_at is null)
    and (finished_at is null or finished_at >= requested_at)
  )
);

create index assistant_requests_sales_requested_idx
  on crm_private.assistant_requests (sales_id, requested_at);
create index assistant_requests_fixture_run_idx
  on crm_private.assistant_requests (fixture_run_id) where fixture_run_id is not null;

alter table crm_private.assistant_requests enable row level security;

create or replace function crm_private.claim_assistant_request(
  p_sales_id bigint,
  p_task text,
  p_limit integer
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := now();
  v_day_start timestamptz := date_trunc('day', v_now, 'UTC');
  v_fixture_run_id text;
  v_used bigint;
  v_id bigint;
begin
  if p_limit is null or p_limit < 1 then
    raise exception using
      errcode = '22023', message = 'invalid assistant limit', hint = 'assistant_invalid_limit';
  end if;
  if p_task is null or p_task not in ('email_draft', 'meeting_brief', 'reply_suggestion') then
    raise exception using
      errcode = '22023', message = 'unknown assistant task', hint = 'assistant_invalid_task';
  end if;

  -- The row lock makes one person's claims take turns, so two at once cannot both take the last one.
  select member.fixture_run_id into v_fixture_run_id
  from public.sales as member
  where member.id = p_sales_id
  for update;
  if not found then
    raise exception using
      errcode = 'P0002', message = 'sales member not found', hint = 'assistant_sales_not_found';
  end if;

  select count(*) into v_used
  from crm_private.assistant_requests as request
  where request.sales_id = p_sales_id and request.requested_at >= v_day_start;
  if v_used >= p_limit then
    return null;
  end if;

  insert into crm_private.assistant_requests (sales_id, task, requested_at, fixture_run_id)
  values (p_sales_id, p_task, v_now, v_fixture_run_id)
  returning id into v_id;
  return v_id;
end;
$$;

revoke all on table crm_private.assistant_requests from public, anon, authenticated, service_role;
revoke all on sequence crm_private.assistant_requests_id_seq from public, anon, authenticated, service_role;
revoke all on function crm_private.claim_assistant_request(bigint, text, integer)
  from public, anon, authenticated, service_role;
