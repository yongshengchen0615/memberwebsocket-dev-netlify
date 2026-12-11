-- The editor's adjacent legacy range check must agree with the common
-- planner. Named admin roster records use their assignment capacity, while
-- old phone holds (and shops that disable roster mode) stay shop-wide.
do $frontdesk$
declare src text;
 old_filter constant text:=$old$and x.request_id like ''PHONE-%%'' and x.start_at<$old$;
 new_filter constant text:=$new$and x.request_id like ''PHONE-%%'' and (not $4::boolean or not x.roster_civil_date) and x.start_at<$new$;
 slots_anchor constant text:='into pos using bid,slot_cursor,total_min;';
 save_anchor constant text:='into pos using bid,v_start_at,total_min;';
 mode_expr constant text:='coalesce((to_jsonb(cfg)->>''technician_hours_enabled'')::boolean,false)';
begin
 select pg_get_functiondef('platform_private.frontdesk_booking_edit_core(uuid,text,text,timestamptz,text,jsonb)'::regprocedure)
 into strict src;
 if length(src)-length(replace(src,old_filter,''))<>2*length(old_filter)
 or length(src)-length(replace(src,slots_anchor,''))<>length(slots_anchor)
 or length(src)-length(replace(src,save_anchor,''))<>length(save_anchor)
 then raise exception 'FRONTDESK_PHONE_ROSTER_HOLD_CONTRACT';end if;
 execute replace(replace(replace(src,old_filter,new_filter),
  slots_anchor,'into pos using bid,slot_cursor,total_min,'||mode_expr||';'),
  save_anchor,'into pos using bid,v_start_at,total_min,'||mode_expr||';');
end
$frontdesk$;
notify pgrst,'reload schema';
