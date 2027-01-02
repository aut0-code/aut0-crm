create or replace function public.set_campaign_steps(p_campaign_id bigint, p_steps jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_campaign constant public.crm_campaigns := crm_private.lock_campaign(p_campaign_id);
  v_count constant integer := case when jsonb_typeof(p_steps) = 'array' then jsonb_array_length(p_steps) end;
  v_is_valid boolean;
  v_is_unchanged boolean;
begin
  if v_campaign.status = 'finished' then
    raise exception using
      errcode = '22023', message = 'a finished campaign cannot change', hint = 'crm_campaign_status_invalid';
  end if;
  if v_count > 5 then
    raise exception using
      errcode = '22023', message = 'a campaign holds at most 5 steps', hint = 'crm_campaign_limit_exceeded';
  end if;

  if v_count > 0 then
    select bool_and((ordered.day_offset > ordered.previous_day_offset) is true) into v_is_valid
    from (
      select parsed.day_offset, lag(parsed.day_offset, 1, -1) over (order by parsed.position) as previous_day_offset
      from (
        select
          listed.position,
          case when jsonb_typeof(listed.step) = 'object' then
            case when listed.step - array['day_offset', 'purpose'] = '{}'
              and jsonb_typeof(listed.step -> 'day_offset') = 'number'
              and listed.step ->> 'day_offset' ~ '^[0-9]{1,3}$'
              and jsonb_typeof(listed.step -> 'purpose') = 'string'
            then (listed.step ->> 'day_offset')::integer end
          end as day_offset
        from jsonb_array_elements(p_steps) with ordinality as listed(step, position)
      ) as parsed
    ) as ordered;
  end if;
  if v_is_valid is not true then
    raise exception using errcode = '22023', message = 'invalid campaign steps', hint = 'crm_campaign_invalid';
  end if;

  select jsonb_agg(
    jsonb_build_object('day_offset', step.day_offset, 'purpose', step.purpose) order by step.step_order
  ) is not distinct from p_steps
  into v_is_unchanged
  from public.crm_campaign_steps as step
  where step.campaign_id = p_campaign_id;

  if not v_is_unchanged then
    delete from public.crm_campaign_steps where campaign_id = p_campaign_id;
    begin
      insert into public.crm_campaign_steps (campaign_id, step_order, day_offset, purpose, fixture_run_id)
      select
        p_campaign_id, listed.position, (listed.step ->> 'day_offset')::smallint, listed.step ->> 'purpose',
        v_campaign.fixture_run_id
      from jsonb_array_elements(p_steps) with ordinality as listed(step, position);
    exception when check_violation or not_null_violation or data_exception then
      raise exception using errcode = '22023', message = 'invalid campaign steps', hint = 'crm_campaign_invalid';
    end;
    perform crm_private.note_campaign_change(p_campaign_id);
  end if;

  return (
    select jsonb_agg(
      jsonb_build_object('step_id', step.id, 'step_order', step.step_order) order by step.step_order
    )
    from public.crm_campaign_steps as step
    where step.campaign_id = p_campaign_id
  );
end;
$$;

create or replace function public.set_campaign_messages(p_campaign_id bigint, p_messages jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_bulk_mail_wording constant text :=
    'unsubscribe|out of office|automatic reply|auto-?reply|mailer-daemon|delivery status notification';
  v_campaign constant public.crm_campaigns := crm_private.lock_campaign(p_campaign_id);
  v_count constant integer := case when jsonb_typeof(p_messages) = 'array' then jsonb_array_length(p_messages) end;
  v_is_valid boolean;
begin
  if v_campaign.status = 'finished' then
    raise exception using
      errcode = '22023', message = 'a finished campaign cannot change', hint = 'crm_campaign_status_invalid';
  end if;
  if v_count > 5000 then
    raise exception using
      errcode = '22023', message = 'a campaign holds at most 5000 messages', hint = 'crm_campaign_limit_exceeded';
  end if;
  if v_count = 0 then
    return;
  end if;

  if v_count > 0 then
    select bool_and(
      case when jsonb_typeof(message) = 'object' then
        message - array['person_id', 'step_id', 'subject', 'body'] = '{}'
        and jsonb_typeof(message -> 'person_id') = 'number'
        and message ->> 'person_id' ~ '^[0-9]{1,18}$'
        and jsonb_typeof(message -> 'step_id') = 'number'
        and message ->> 'step_id' ~ '^[0-9]{1,18}$'
        and jsonb_typeof(message -> 'subject') = 'string'
        and message ->> 'subject' !~* c_bulk_mail_wording
        and jsonb_typeof(message -> 'body') = 'string'
        and message ->> 'body' !~* c_bulk_mail_wording
      end is true
    ) into v_is_valid
    from jsonb_array_elements(p_messages) as message;
  end if;
  if v_is_valid then
    select count(distinct (person.id, step.id)) = v_count into v_is_valid
    from jsonb_to_recordset(p_messages) as entry(person_id bigint, step_id bigint)
    join public.crm_campaign_people as person
      on person.id = entry.person_id and person.campaign_id = p_campaign_id and person.state = 'included'
    join public.crm_campaign_steps as step
      on step.id = entry.step_id and step.campaign_id = p_campaign_id;
  end if;
  if v_is_valid is not true then
    raise exception using errcode = '22023', message = 'invalid campaign message', hint = 'crm_campaign_invalid';
  end if;

  begin
    insert into public.crm_campaign_messages as saved
      (campaign_id, person_id, step_id, subject, body, fixture_run_id)
    select p_campaign_id, entry.person_id, entry.step_id, entry.subject, entry.body, v_campaign.fixture_run_id
    from jsonb_to_recordset(p_messages) as entry(person_id bigint, step_id bigint, subject text, body text)
    on conflict (person_id, step_id) do update
    set subject = excluded.subject, body = excluded.body
    where (saved.subject, saved.body) is distinct from (excluded.subject, excluded.body);
  exception when check_violation or not_null_violation or data_exception then
    raise exception using errcode = '22023', message = 'invalid campaign message', hint = 'crm_campaign_invalid';
  end;
  if found then
    perform crm_private.note_campaign_change(p_campaign_id);
  end if;
end;
$$;

revoke all on function
  public.set_campaign_steps(bigint, jsonb),
  public.set_campaign_messages(bigint, jsonb)
from public, anon, authenticated, service_role;
grant execute on function
  public.set_campaign_steps(bigint, jsonb),
  public.set_campaign_messages(bigint, jsonb)
to authenticated, service_role;
