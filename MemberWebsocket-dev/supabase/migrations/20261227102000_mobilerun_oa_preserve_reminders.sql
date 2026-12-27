-- TEST #952. A confirmation and a member-selected reminder have separate
-- event keys. Neither change reminder eligibility/timing nor issue a send.
-- Keep the existing source, authorization, audit and recipient checks.
do $patch$
declare
 source_def text;
 confirm_def text;
 old_exclusion constant text := $old$    -- The normal confirmation trigger can immediately enqueue a second,
    -- late reminder. Never choose such a row for a one-notice operation.
    and (b.reminder_enabled is false or b.reminder_lead_hours is null or
     platform_private.booking_reminder_due(b.start_at,b.reminder_time,b.reminder_lead_hours)>clock_timestamp())
$old$;
 old_filter constant text := $old$  from %1$I.notice_outbox n where n.booking_id=$1 and n.channel='member'
   and (n.event_key like $1::text||':confirmed:%%' or n.event_key like $1::text||':reminder:%%')$old$;
 confirm_only constant text := $new$  from %1$I.notice_outbox n where n.booking_id=$1 and n.channel='member'
   and n.event_key like $1::text||':confirmed:%%'$new$;
begin
 select pg_get_functiondef('platform_private.mobilerun_quote_source_matches(uuid,uuid,uuid,uuid,uuid,text,timestamptz)'::regprocedure)
  into strict source_def;
 select pg_get_functiondef('platform_private.mobilerun_oa_confirm(platform_private.mobilerun_oa_trials,jsonb)'::regprocedure)
  into strict confirm_def;
 if length(source_def)-length(replace(source_def,old_exclusion,'')) is distinct from length(old_exclusion)
   or length(confirm_def)-length(replace(confirm_def,old_filter,'')) is distinct from length(old_filter) then
  raise exception 'OA_REMINDER_CONTRACT_CHANGED';
 end if;
 -- pg_get_functiondef uses CREATE OR REPLACE, retaining private ACLs.
 execute replace(source_def,old_exclusion,'');
 execute replace(confirm_def,old_filter,confirm_only);
end $patch$;
