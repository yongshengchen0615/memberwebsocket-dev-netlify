-- Keep the blueprint tenant-local. Install the paired-insert and audited
-- review decisions together, through the existing post-registration hook.
-- No change to business_sql, the scope guard, or any existing merchant.
do $blueprint$
declare
  tpl jsonb; i text; table_idx text; col_idx text; picture jsonb; d text; marker text;
  admin_only constant text := $a$platform_private.admin_paired_walkin_source(TG_TABLE_SCHEMA,to_jsonb(NEW)) is not null$a$;
  paired constant text := $a$(platform_private.frontdesk_paired_phone_source(TG_TABLE_SCHEMA,to_jsonb(NEW)) is not null or platform_private.admin_paired_walkin_source(TG_TABLE_SCHEMA,to_jsonb(NEW)) is not null)$a$;
  intro constant text := $a$begin
  if TG_OP = 'INSERT' then$a$;
  confirmed constant text := $a$when 'confirmed' then case when platform_private.frontdesk_review_kind(TG_TABLE_SCHEMA,NEW.id,'confirmed')='modification' then '【確認修改預約】' else '【預約確認】' end$a$;
  rejected constant text := $a$when 'rejected' then case when platform_private.frontdesk_review_kind(TG_TABLE_SCHEMA,NEW.id,'rejected')='modification' then '【拒絕修改預約】' else '【預約未通過】' end$a$;
begin
  -- Fail before changing the template if the registered-tenant hook has drifted.
  d:=pg_get_functiondef('platform_private.install_booking_rejection(text)'::regprocedure);
  marker:='perform platform_private.install_frontdesk_paired_notice(p_schema);';
  if length(d)-length(replace(d,marker,''))<>length(marker)
     or to_regprocedure('platform_private.install_frontdesk_paired_notice(text)') is null
     or to_regprocedure('platform_private.frontdesk_paired_phone_source(text,jsonb)') is null
     or to_regprocedure('platform_private.admin_paired_walkin_source(text,jsonb)') is null
     or to_regprocedure('platform_private.frontdesk_review_kind(text,uuid,text)') is null
  then raise exception 'NOTICE_INSTALLER_CONTRACT_CHANGED'; end if;
  select snapshot into strict tpl from platform_private.business_templates
    where version='business-v1-20261019' for update;
  select (f.ord-1)::text, f.obj->>'definition' into strict i,d
    from jsonb_array_elements(tpl->'functions') with ordinality f(obj,ord)
    where f.obj->>'name'='notice_enqueue';
  marker := $a$begin
  if TG_OP = 'INSERT' and
     $a$ || case when strpos(d,paired)>0 then paired else admin_only end || $a$
    then return null;end if;
  if TG_OP = 'INSERT' then$a$;
  if d is null or length(d)-length(replace(d,marker,''))<>length(marker)
    or length(d)-length(replace(d,confirmed,''))<>length(confirmed)
    or length(d)-length(replace(d,rejected,''))<>length(rejected)
  then raise exception 'NOTICE_BLUEPRINT_CONTRACT_CHANGED'; end if;
  d:=replace(replace(replace(d,marker,intro),confirmed,$a$when 'confirmed' then '【預約確認】'$a$),
    rejected,$a$when 'rejected' then '【預約未通過】'$a$);
  if platform_private.business_sql(d,'business_00000000000000000000000000000000')
    ~ '\m(public|platform_private|line_config|vault|cron)\.'
  then raise exception 'UNSCOPED_BUSINESS_FUNCTION: notice_enqueue'; end if;
  tpl:=jsonb_set(tpl,array['functions',i,'definition'],to_jsonb(d));

  -- 20261128200000 encoded missing DEFAULT as empty SQL for this one column.
  select (t.ord-1)::text,(c.ord-1)::text,c.obj into strict table_idx,col_idx,picture
    from jsonb_array_elements(tpl->'tables') with ordinality t(obj,ord)
    cross join lateral jsonb_array_elements(t.obj->'columns') with ordinality c(obj,ord)
    where t.obj->>'name'='members' and c.obj->>'name'='line_picture_url';
  if not (picture @> '{"type":"text","notNull":false,"identity":"","generated":""}')
     or not (picture ? 'default') or coalesce(picture->>'default','')<>''
  then raise exception 'MEMBER_PICTURE_DEFAULT_CHANGED'; end if;
  tpl:=jsonb_set(tpl,array['tables',table_idx,'columns',col_idx,'default'],'null'::jsonb);
  update platform_private.business_templates set snapshot=tpl where version='business-v1-20261019';
end $blueprint$;

create or replace function platform_private.install_frontdesk_paired_notice(p_schema text)
returns void language plpgsql security definer set search_path='' as $install$
declare
  d text;
  admin_only constant text := $a$platform_private.admin_paired_walkin_source(TG_TABLE_SCHEMA,to_jsonb(NEW)) is not null$a$;
  phone constant text := $a$platform_private.frontdesk_paired_phone_source(TG_TABLE_SCHEMA,to_jsonb(NEW)) is not null$a$;
  intro constant text := $a$begin
  if TG_OP = 'INSERT' then$a$;
  old_intro constant text := $a$begin
  if TG_OP = 'INSERT' and
     $a$ || admin_only || $a$
    then return null;end if;
  if TG_OP = 'INSERT' then$a$;
  paired constant text := replace(old_intro,admin_only,'('||phone||' or '||admin_only||')');
  paired_multiline constant text := replace(old_intro,admin_only,'('||phone||E'\n       or '||admin_only||')');
  confirmed constant text := $a$when 'confirmed' then '【預約確認】'$a$;
  rejected constant text := $a$when 'rejected' then '【預約未通過】'$a$;
  reviewed_confirmed constant text := $a$when 'confirmed' then case when platform_private.frontdesk_review_kind(TG_TABLE_SCHEMA,NEW.id,'confirmed')='modification' then '【確認修改預約】' else '【預約確認】' end$a$;
  reviewed_rejected constant text := $a$when 'rejected' then case when platform_private.frontdesk_review_kind(TG_TABLE_SCHEMA,NEW.id,'rejected')='modification' then '【拒絕修改預約】' else '【預約未通過】' end$a$;
begin
  if p_schema is null or p_schema !~ '^business_[0-9a-f]{32}$' or
    not exists(select 1 from platform_private.tenants where runtime_schema=p_schema)
  then raise exception 'BUSINESS_SCHEMA_INVALID'; end if;
  select pg_get_functiondef(format('%I.notice_enqueue()',p_schema)::regprocedure) into strict d;
  -- Explicit reinstall may encounter the historical admin-only form. Never
  -- accept a partial installation just because it mentions the phone helper.
  if strpos(d,reviewed_confirmed)>0 and strpos(d,reviewed_rejected)>0 then
    if strpos(d,paired)>0 or strpos(d,paired_multiline)>0 then return; end if;
    if length(d)-length(replace(d,old_intro,''))=length(old_intro) and strpos(d,phone)=0 then
      execute replace(d,old_intro,paired);
      return;
    end if;
  end if;
  if length(d)-length(replace(d,intro,''))<>length(intro)
    or length(d)-length(replace(d,confirmed,''))<>length(confirmed)
    or length(d)-length(replace(d,rejected,''))<>length(rejected)
  then raise exception 'BOOKING_NOTICE_ENQUEUE_CONTRACT_CHANGED'; end if;
  execute replace(replace(replace(d,intro,paired),confirmed,reviewed_confirmed),rejected,reviewed_rejected);
end $install$;
revoke all on function platform_private.install_frontdesk_paired_notice(text) from public,anon,authenticated;
