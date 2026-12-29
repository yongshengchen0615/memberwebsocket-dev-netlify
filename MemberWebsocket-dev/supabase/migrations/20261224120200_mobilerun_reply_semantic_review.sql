-- TEST only. Persist solely the independently native-verified, bounded and
-- redacted reply. The single record carries immutable AI evidence and separate
-- human correction; it has no relation to the booking status writer.
create table platform_private.mobilerun_reply_semantic_records(
 id uuid primary key default pg_catalog.gen_random_uuid(),
 tenant_id uuid not null references platform_private.tenants(id) on delete cascade,
 destination_id uuid not null,
 reference uuid not null,
 reply_text text not null check(char_length(reply_text) between 1 and 300),
 ai_decision text not null check(ai_decision in('success','not_success','unclear')),
 observed_at timestamptz not null default clock_timestamp(),
 manual_decision boolean,
 manual_at timestamptz,
 manual_actor text,
 manual_audit jsonb not null default '[]'::jsonb,
 revision uuid not null default pg_catalog.gen_random_uuid(),
 unique(tenant_id,destination_id,reference,reply_text),
 check((manual_decision is null and manual_at is null and manual_actor is null) or
  (manual_decision is not null and manual_at is not null and manual_actor is not null))
);
alter table platform_private.mobilerun_reply_semantic_records enable row level security;
revoke all on platform_private.mobilerun_reply_semantic_records from public,anon,authenticated,service_role;
create index mobilerun_reply_semantic_recent on platform_private.mobilerun_reply_semantic_records(tenant_id,observed_at desc,id desc);

-- This is called by the existing authorized settings endpoint after the
-- original tenant/actor/booking-settings grant checks. No opaque ref, room,
-- provider task or internal actor identity is exposed to either administrator.
create function platform_private.mobilerun_reply_semantic_summary(p_tenant uuid,p_root boolean)
returns jsonb language sql stable set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('text',reply_text,'aiDecision',ai_decision,
  'manualDecision',manual_decision,'manualAt',manual_at,'checkedAt',observed_at,
  'confirmed',coalesce(manual_decision,ai_decision='success')) ||
  case when p_root then jsonb_build_object('id',id,'revision',revision) else '{}'::jsonb end order by observed_at desc,id desc),'[]'::jsonb)
 from (select * from platform_private.mobilerun_reply_semantic_records where tenant_id=p_tenant
  order by observed_at desc,id desc limit 20) recent;
$$;
revoke all on function platform_private.mobilerun_reply_semantic_summary(uuid,boolean) from public,anon,authenticated,service_role;
DO $install$
DECLARE d text; anchor constant text := $old$'reviews',platform_private.mobilerun_reply_review_summary(p_tenant));$old$;
BEGIN
 d:=pg_get_functiondef('public.platform_mobilerun_reply_settings(text,uuid,timestamptz,boolean,text,boolean,integer,uuid[],uuid)'::regprocedure);
 IF length(d)-length(replace(d,anchor,''))<>length(anchor) THEN RAISE EXCEPTION 'RELAY_REPLY_SETTINGS_CONTRACT_CHANGED'; END IF;
 EXECUTE replace(d,anchor,$new$'reviews',platform_private.mobilerun_reply_review_summary(p_tenant),'reviewRecords',platform_private.mobilerun_reply_semantic_summary(p_tenant,p_root));$new$);
END;
$install$;

-- Generic legacy receipts remain for source uncertainty only. The same
-- independently verified row is shown once, in the dedicated semantic list.
create or replace function platform_private.mobilerun_reply_review_summary(p_tenant uuid)
returns jsonb language sql stable set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('checkedAt',updated_at,'reason',case when coalesce(jsonb_array_length(results),0)>0 then 'source_unverified' else 'read_uncertain' end,
  'count',coalesce(jsonb_array_length(results),0)) order by updated_at desc),'[]'::jsonb)
 from (select updated_at,results from platform_private.mobilerun_reply_scans where tenant_id=p_tenant and status='review'
  and (room_verified_at is null or coalesce(jsonb_array_length(results),0)>0) order by updated_at desc,id desc limit 20) recent;
$$;

-- Ignore only independently validated calendar datetime tokens for PHONE
-- detection. Other contact checks still inspect the actual unmodified text.
create function platform_private.mobilerun_reply_phone_guard_text(p_wording text)
returns text language plpgsql immutable set search_path='' as $$
declare token text[]; rest text:=p_wording; prior text:=''; checked text:=''; before_token text; after_token text; at_pos integer; calendar_ok boolean;
begin
 if p_wording is null or char_length(p_wording)>300 then return p_wording;end if;
 for token in select regexp_matches(p_wording,'(([0-9]{4})-([0-9]{2})-([0-9]{2}) ([0-9]{2}):([0-9]{2}))','g') loop
  at_pos:=strpos(rest,token[1]);
  before_token:=substr(rest,1,at_pos-1);after_token:=substr(rest,at_pos+char_length(token[1]));
  prior:=prior||before_token;
  calendar_ok:=false;
  begin
   perform pg_catalog.make_date(token[2]::integer,token[3]::integer,token[4]::integer);
   calendar_ok:=token[2]::integer>=1 and token[5]::integer<=23 and token[6]::integer<=59;
  exception when datetime_field_overflow then calendar_ok:=false;
  end;
  if prior ~* '[A-Z0-9０-９+＋]$' or prior ~ '[0-9０-９+＋][[:space:]().（）．－–—-]*$'
   or after_token ~* '^[A-Z0-9０-９]' or after_token ~ '^[[:space:]().（）．－–—-]*[0-9０-９]' then calendar_ok:=false;end if;
  checked:=checked||before_token||case when calendar_ok then '［日期時間］' else token[1] end;
  prior:=prior||token[1];rest:=after_token;
 end loop;
 return checked||rest;
end $$;
revoke all on function platform_private.mobilerun_reply_phone_guard_text(text) from public,anon,authenticated,service_role;

-- Dedicated service-role entry point, not a browser write. Hold the same
-- shared lease fence and revalidate the entire authorized native scan scope
-- before committing the ORIGINAL finish path; a cancelled stale scan is not
-- evidence. Never infer native proof from a literal booking reference alone.
create function public.mobilerun_reply_finish_observed(
 p_tenant uuid,p_lease uuid,p_scan uuid,p_task text,p_success_refs uuid[],p_review_refs uuid[],p_observation jsonb
) returns boolean language plpgsql security definer set search_path='' as $$
declare scan platform_private.mobilerun_reply_scans; scope jsonb; ref uuid; decision text; wording text;
 allowed uuid[]; accepted boolean; capability boolean;
begin
 if p_tenant is null or p_lease is null or p_scan is null or coalesce(p_task,'') !~ '^[A-Za-z0-9-]{1,100}$'
  or p_success_refs is null or p_review_refs is null or jsonb_typeof(p_observation) is distinct from 'object'
  or (select count(*) from jsonb_object_keys(p_observation))<>3
  or coalesce(p_observation->>'reference','') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
  or jsonb_typeof(p_observation->'text') is distinct from 'string'
  or coalesce(p_observation->>'decision','') not in('success','not_success','unclear') then return false;end if;
 ref:=(p_observation->>'reference')::uuid;decision:=p_observation->>'decision';wording:=btrim(p_observation->>'text');
 if (decision='success' and p_success_refs is distinct from array[ref]) or
  (decision<>'success' and (cardinality(p_success_refs)<>0 or not ref=any(p_review_refs))) then return false;end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 begin
  select native_quote_verified into capability from platform_private.mobilerun_reply_runtime where singleton for share nowait;
 exception when lock_not_available then return false;
 end;
 if capability is distinct from true then return false;end if;
 perform 1 from platform_private.mobilerun_booking_relay_lanes where tenant_id=p_tenant and phase='owned' and enabled
  and lease_id=p_lease and lease_until>clock_timestamp() for update;
 if not found then return false;end if;
 select * into scan from platform_private.mobilerun_reply_scans where id=p_scan and tenant_id=p_tenant and status='running'
  and provider_task_id=p_task for update;
 if not found or not ref=any(scan.refs) then return false;end if;
 scope:=platform_private.mobilerun_reply_scan_scope(p_scan);
 if scope is not null then select array_agg(value::uuid) into allowed from jsonb_array_elements_text(scope->'references');end if;
 if cardinality(p_success_refs)>0 then
  accepted:=public.mobilerun_reply_finish_verified(p_tenant,p_lease,p_scan,p_task,p_success_refs,p_review_refs);
 else
  accepted:=platform_private.mobilerun_reply_record_review(p_tenant,p_lease,p_scan,p_task,'observed',p_review_refs);
 end if;
 if accepted is distinct from true then return false;end if;
 if allowed is null or not ref=any(allowed) or not exists(select 1 from platform_private.mobilerun_reply_scans where id=p_scan and status in('done','review')) then return true;end if;
 -- Further independent storage-side guard against accidentally passing raw
 -- contact/identity or original booking text. A rejected text never alters the
 -- canonical success or review outcome already recorded above.
 update platform_private.mobilerun_reply_scans set room_verified_at=clock_timestamp() where id=p_scan;
 if char_length(wording) not between 1 and 300 or wording ~ '[[:cntrl:]]'
  or wording ~* '(https?://|www\.|[[:alnum:]._%+-]+@[[:alnum:].-]+\.[[:alpha:]]{2,}|[A-Z0-9-]+(\.[A-Z0-9-]+)*\.[A-Z]{2,24}|[A-Z][12][0-9]{8}|預約識別碼|-----取消預約-----)'
  or platform_private.mobilerun_reply_phone_guard_text(wording) ~ '[0-9０-９]([[:space:]().（）．－–—-]*[0-9０-９]){6,}'
  or wording ~* '(姓名|電話|手機|地址|身分證|身份證|聯絡方式|LINE[[:space:]]*ID|帳號)[[:space:]]*([:：]|[+＋]?[0-9０-９])' then return true;end if;
 insert into platform_private.mobilerun_reply_semantic_records(tenant_id,destination_id,reference,reply_text,ai_decision)
  values(p_tenant,scan.destination_id,ref,wording,decision) on conflict(tenant_id,destination_id,reference,reply_text) do nothing;
 -- This exact scan alone now has proven source evidence. A later uncertain
 -- scan of the same reference must remain in the generic review summary.
 update platform_private.mobilerun_reply_scans set results=(select coalesce(jsonb_agg(v),'[]'::jsonb)
  from jsonb_array_elements(coalesce(results,'[]'::jsonb)) v where v->>'reference'<>ref::text)
  where id=p_scan;
 return true;
end $$;
revoke all on function public.mobilerun_reply_finish_observed(uuid,uuid,uuid,text,uuid[],uuid[],jsonb) from public,anon,authenticated,service_role;
grant execute on function public.mobilerun_reply_finish_observed(uuid,uuid,uuid,text,uuid[],uuid[],jsonb) to service_role;

-- Semantic-only correction. No calls into booking, billing, notices,
-- provider or recognition policy. Current root authority and row scope are
-- established inside the same transaction; stale edits cannot overwrite.
create function public.platform_mobilerun_reply_review_label(p_actor text,p_tenant uuid,p_record uuid,p_revision uuid,p_confirmed boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare record platform_private.mobilerun_reply_semantic_records; stamp timestamptz;
begin
 perform platform_private.mobilerun_require_platform_root(p_actor);
 if p_tenant is null or p_record is null or p_revision is null or p_confirmed is null then raise exception 'RELAY_REPLY_INVALID';end if;
 select * into record from platform_private.mobilerun_reply_semantic_records where id=p_record and tenant_id=p_tenant for update;
 if not found then raise exception 'RELAY_REPLY_INVALID';end if;
 if record.revision is distinct from p_revision then raise exception 'RELAY_CONFIG_CONFLICT';end if;
 if record.manual_decision is distinct from p_confirmed then
  stamp:=clock_timestamp();
  update platform_private.mobilerun_reply_semantic_records set manual_decision=p_confirmed,manual_at=stamp,manual_actor=p_actor,
   manual_audit=manual_audit||jsonb_build_array(jsonb_build_object('at',stamp,'actor',p_actor,'decision',p_confirmed)),revision=pg_catalog.gen_random_uuid()
   where id=p_record and tenant_id=p_tenant;
 end if;
 return jsonb_build_object('reviewRecords',platform_private.mobilerun_reply_semantic_summary(p_tenant,true));
end $$;
revoke all on function public.platform_mobilerun_reply_review_label(text,uuid,uuid,uuid,boolean) from public,anon,authenticated,service_role;
grant execute on function public.platform_mobilerun_reply_review_label(text,uuid,uuid,uuid,boolean) to service_role;
notify pgrst,'reload schema';
