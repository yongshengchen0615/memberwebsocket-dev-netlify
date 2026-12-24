-- TEST only. The existing settings RPC owns the merchant/role gate. Show
-- bounded generic review metadata, not quote IDs, task IDs, names or text.
create index mobilerun_reply_review_recent on platform_private.mobilerun_reply_scans(tenant_id,updated_at desc) where status='review';
create function platform_private.mobilerun_reply_review_summary(p_tenant uuid)
returns jsonb language sql stable set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('checkedAt',updated_at,'reason',case when coalesce(jsonb_array_length(results),0)>0 then 'source_unverified' else 'read_uncertain' end,
  'count',coalesce(jsonb_array_length(results),0)) order by updated_at desc),'[]'::jsonb)
 from (select updated_at,results from platform_private.mobilerun_reply_scans where tenant_id=p_tenant and status='review' order by updated_at desc,id desc limit 20) recent;
$$;
revoke all on function platform_private.mobilerun_reply_review_summary(uuid) from public,anon,authenticated,service_role;
DO $install$
DECLARE d text; anchor constant text := $anchor$'revision',cfg.revision,'rooms',rooms);$anchor$;
BEGIN
 d:=pg_get_functiondef('public.platform_mobilerun_reply_settings(text,uuid,timestamptz,boolean,text,boolean,integer,uuid[],uuid)'::regprocedure);
 IF length(d)-length(replace(d,anchor,''))<>length(anchor) THEN RAISE EXCEPTION 'RELAY_REPLY_SETTINGS_CONTRACT_CHANGED'; END IF;
 d:=replace(d,anchor,$new$'revision',cfg.revision,'rooms',rooms,'reviews',platform_private.mobilerun_reply_review_summary(p_tenant));$new$);
 EXECUTE d;
END;
$install$;
