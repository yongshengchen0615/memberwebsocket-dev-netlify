-- Extend the approved per-operator write choices, without changing any
-- stored grants, feature availability, or ownership and tenant checks.
DO $migration$
DECLARE
 d text;
 allow_anchor constant text := '''membership.records-scoped'',';
 preserve_anchor constant text := '  if jsonb_typeof(new_features)<>''object'' or not exists(select 1 from jsonb_each(new_features))';
BEGIN
 SELECT pg_get_functiondef('public.platform_root_review_merchant_operator(text,uuid,text,integer,text,jsonb)'::regprocedure) INTO STRICT d;
 IF length(d)-length(replace(d,allow_anchor,''))<>length(allow_anchor)
    OR length(d)-length(replace(d,preserve_anchor,''))<>length(preserve_anchor)
 THEN RAISE EXCEPTION 'OPERATOR_MEMBERSHIP_ACTIONS_CONTRACT_CHANGED'; END IF;
 d:=replace(d,allow_anchor,allow_anchor||$allow$
   'membership.member-actions-scoped','membership.member-status','membership.member-removal',
   'membership.member-logout','membership.grant-presets',$allow$);
 d:=replace(d,preserve_anchor,$preserve$
  -- Preserve explicit decisions when an older detailed-grant form saves a
  -- different part of the operator's permissions. A current form includes
  -- the marker even when all four choices are unchecked.
  if new_features->>'membership'='true' and new_actions is not null
     and g.action_grants ? 'membership.member-actions-scoped'
     and not (new_actions ? 'membership.member-actions-scoped') then
   select jsonb_agg(value order by value) into new_actions from jsonb_array_elements(
    (new_actions - array['membership.member-status','membership.member-removal',
       'membership.member-logout','membership.grant-presets']) ||
    (select jsonb_agg(value) from jsonb_array_elements(g.action_grants) as prior(value)
     where value #>> '{}' in ('membership.member-actions-scoped','membership.member-status',
       'membership.member-removal','membership.member-logout','membership.grant-presets'))
   );
  end if;
$preserve$||preserve_anchor);
 EXECUTE d;
END $migration$;
