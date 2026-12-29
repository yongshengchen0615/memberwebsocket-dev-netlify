-- TEST: only an enabled merchant no-show policy extends member cancellation
-- through the exact booking-start-plus-grace boundary. Do not change any
-- receipt, authorization, notification, or settlement path.
do $grace$
declare
  d text;
  declaration_anchor constant text := '  b record;';
  boundary_anchor constant text := $old$  if b.start_at is null or b.start_at <= (clock_timestamp() at time zone 'Asia/Taipei') then
    raise exception 'BOOKING_TIME_PASSED';
  end if;$old$;
  member_lock constant text := $member$  execute format(
    'select id from %I.members where id=$1 and line_user_id=$2 and status=''active'' and membership_status=''active'' for share',
    t.runtime_schema
  ) into m using p_member_id,p_actor;
  if m.id is null then raise exception 'MEMBERSHIP_REQUIRED'; end if;$member$;
  booking_lock_end constant text := $booking$  if b.id is null then raise exception 'BOOKING_NOT_FOUND'; end if;$booking$;
  boundary_new constant text := $new$  execute format('select enabled,grace_minutes from %I.booking_no_show_policy where id for share',t.runtime_schema)
    into risk;
  checked_at := clock_timestamp() at time zone 'Asia/Taipei';
  if b.start_at is null then raise exception 'BOOKING_TIME_PASSED'; end if;
  if risk.enabled is true then
    -- A configured zero is meaningful; invalid/missing enabled values fail closed.
    if risk.grace_minutes is null or risk.grace_minutes < 0
       or checked_at > b.start_at + make_interval(mins=>risk.grace_minutes) then
      raise exception 'BOOKING_TIME_PASSED';
    end if;
  elsif checked_at >= b.start_at then
    raise exception 'BOOKING_TIME_PASSED';
  end if;$new$;
begin
  d:=pg_get_functiondef('public.platform_member_direct_cancel_booking(uuid,uuid,uuid,text,timestamptz)'::regprocedure);
  if length(d)-length(replace(d,declaration_anchor,''))<>length(declaration_anchor)
     or length(d)-length(replace(d,boundary_anchor,''))<>length(boundary_anchor)
  then raise exception 'MEMBER_CANCEL_GRACE_CONTRACT_CHANGED'; end if;
  if length(d)-length(replace(d,member_lock,''))<>length(member_lock) or length(d)-length(replace(d,booking_lock_end,''))<>length(booking_lock_end)
  then raise exception 'MEMBER_CANCEL_LOCK_CONTRACT_CHANGED';end if;
  -- Verify identity before booking lock without holding a member lock. Reverify
  -- and lock the member after booking, matching every no-show writer.
  d:=replace(replace(d,member_lock,replace(member_lock,' for share','')),booking_lock_end,booking_lock_end||E'\n\n'||member_lock);
  execute replace(replace(d,declaration_anchor,declaration_anchor||E'\n  risk record;\n  checked_at timestamp;'),boundary_anchor,boundary_new);
end $grace$;
NOTIFY pgrst,'reload schema';
