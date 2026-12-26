-- Reuse the existing minute-based tenant tick and authenticated grant worker.
-- A signup must be delivered even when the unrelated grant queue is empty.
-- Keep all existing grant/ticket/booking branches, expiry and credentials
-- checks; join-only work is bounded and cannot suppress regular grant work.
do $migration$
declare definition text;
 old_declare text := 'grant_secret text; due boolean; processed integer:=0;';
 old_gate text := 'if ((t.features->>''events'')::boolean or (t.features->>''membership'')::boolean or (t.features->>''points'')::boolean) and (t.credentials_configured or exists(select 1 from jsonb_each(t.module_line) m where m.key in (''membership'',''points'',''events'') and (m.value->>''credentialsConfigured''=''true'' or m.value->''notifications''->''member''->>''mode'' in (''custom'',''disabled'')))) then';
 old_query text := 'execute format(''select exists(select 1 from %I.scheduled_grant_messages where status=''''pending'''' and scheduled_for<=now())'',t.runtime_schema) into due;';
 new_gate text := $patch$-- member-join-admin-notice-scheduler
   join_due:=false;
   begin
    if t.features->>'membership'='true' then
     perform public.platform_queue_member_join_admin_notices(t.id,20);
    end if;
    -- Cancellation and lease expiry must not be forgotten when a feature
    -- is disabled or when a previous worker stopped before its receipt.
    update platform_private.member_join_admin_notices
      set status='uncertain',lease_until=null,last_result='lease_expired'
      where tenant_id=t.id and status='sending' and (lease_until is null or lease_until<=clock_timestamp());
    update platform_private.member_join_admin_notices
      set status='cancelled',last_result=case when event_at<clock_timestamp()-interval '24 hours' then 'notice_expired' else 'feature_disabled' end
      where tenant_id=t.id and status='pending' and
       (event_at<clock_timestamp()-interval '24 hours' or t.features->>'membership' is distinct from 'true' or t.features->>'booking' is distinct from 'true');
    if t.features->>'membership'='true' and t.features->>'booking'='true' then
     select exists(select 1 from platform_private.member_join_admin_notices
       where tenant_id=t.id and status='pending' and next_attempt_at<=clock_timestamp() and attempt_count<3)
       into join_due;
    end if;
   exception when others then
    join_due:=false;
    insert into platform_private.audit_events(actor,tenant_id,action,detail)
      values('system',t.id,'MEMBER_JOIN_JOB_FAILED',jsonb_build_object('code',sqlstate));
   end;
   if join_due or ((t.features->>'events')::boolean or (t.features->>'membership')::boolean or (t.features->>'points')::boolean) and (t.credentials_configured or exists(select 1 from jsonb_each(t.module_line) m where m.key in ('membership','points','events') and (m.value->>'credentialsConfigured'='true' or m.value->'notifications'->'member'->>'mode' in ('custom','disabled')))) then$patch$;
begin
 select pg_get_functiondef('public.platform_tick_businesses()'::regprocedure) into strict definition;
 if position('member-join-admin-notice-scheduler' in definition)>0 then return; end if;
 if position(old_declare in definition)=0 or position(old_gate in definition)=0 or position(old_query in definition)=0 then
  raise exception 'MEMBER_JOIN_SCHEDULER_CONTRACT_CHANGED';
 end if;
 definition:=replace(definition,old_declare,'grant_secret text; due boolean; join_due boolean; processed integer:=0;');
 definition:=replace(definition,old_gate,new_gate);
 definition:=replace(definition,old_query,old_query||' due:=due or join_due;');
 execute definition;
end $migration$;
notify pgrst,'reload schema';
