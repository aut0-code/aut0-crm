-- One transaction for the version check, the settings and the people, so a failure or a teammate's save cannot land
-- between them. A new campaign needs a request key: a retry finds the campaign the first try made and changes nothing.
-- is_conflict says that the retry carried other content than that first try.
create or replace function public.save_campaign_draft(
  p_campaign jsonb,
  p_contact_ids bigint[] default null,
  p_expected_version text default null,
  p_request_key text default null
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  c_operation constant text := 'save_campaign';
  v_request_hash text;
  v_claim record;
  v_campaign_id bigint;
begin
  if p_campaign ? 'id' then
    perform public.assert_campaign_version((p_campaign ->> 'id')::bigint, p_expected_version);
  else
    v_request_hash := crm_private.request_payload_hash(
      jsonb_build_object('campaign', p_campaign, 'contact_ids', p_contact_ids)
    );
    begin
      select * into v_claim from crm_private.claim_request_key(c_operation, p_request_key, v_request_hash);
    exception when unique_violation then
      select keys.result_entity_id into strict v_campaign_id
      from public.crm_request_keys as keys
      where keys.principal_id = crm_private.current_request_principal()
        and keys.operation = c_operation
        and keys.request_key = p_request_key;
      return jsonb_build_object('campaign_id', v_campaign_id, 'is_conflict', true);
    end;
    if v_claim.replayed then
      return jsonb_build_object('campaign_id', v_claim.result_entity_id, 'is_conflict', false);
    end if;
  end if;

  v_campaign_id := public.save_campaign(p_campaign);
  if p_contact_ids is not null then
    perform public.build_campaign_people(v_campaign_id, p_contact_ids);
  end if;
  if v_request_hash is not null then
    perform crm_private.complete_request_key(
      c_operation, p_request_key, v_request_hash, 'crm_campaigns', v_campaign_id, gen_random_uuid()
    );
  end if;
  return jsonb_build_object('campaign_id', v_campaign_id, 'is_conflict', false);
end;
$$;

revoke all on function public.save_campaign_draft(jsonb, bigint[], text, text)
from public, anon, authenticated, service_role;
grant execute on function public.save_campaign_draft(jsonb, bigint[], text, text) to authenticated, service_role;
