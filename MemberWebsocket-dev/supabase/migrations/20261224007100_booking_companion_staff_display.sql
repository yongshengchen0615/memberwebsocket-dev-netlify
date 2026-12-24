-- Staff can distinguish booked companions by name within already authorized
-- booking details. Do not expose friend codes, phones, or recipient ids in
-- the staff projection. Notification formatting and destinations remain intact.
DO $patch$
DECLARE d text;
BEGIN
 SELECT pg_get_functiondef('platform_private.frontdesk_booking_json(text,uuid)'::regprocedure) INTO STRICT d;
 d:=platform_private.friend_booking_bonus_replace_once(d,$a$'position',bp.position,$a$,
  $a$'position',bp.position,'friendName',(SELECT f.display_name FROM %1$I.members f WHERE f.id=bp.friend_member_id),$a$);
 EXECUTE d;
 SELECT pg_get_functiondef('platform_private.frontdesk_booking_edit_scoped(uuid,text,text,timestamptz,text,jsonb,boolean,boolean)'::regprocedure) INTO STRICT d;
 -- Enrich only the read-only editor options. Do not write names into the
 -- existing before/after audit or notification comparison snapshots.
 d:=platform_private.friend_booking_bonus_replace_once(d,$a$ if p_action='options' then$a$,
  $a$ if p_action='options' then
  execute format($names$
   select jsonb_agg(j||jsonb_build_object('friendName',f.display_name) order by (j->>'position')::int)
   from jsonb_array_elements($1) j
   left join %1$I.booking_participants p on p.booking_id=$2 and p.position=(j->>'position')::int
   left join %1$I.members f on f.id=p.friend_member_id
  $names$,s) into before_rows using before_rows,bid;$a$);
 d:=platform_private.friend_booking_bonus_replace_once(d,$a$'position',j->'position','technicianId',j->'technicianId',$a$,
  $a$'position',j->'position','friendName',j->'friendName','technicianId',j->'technicianId',$a$);
 EXECUTE d;
END $patch$;

DO $root_display$
DECLARE d text;
BEGIN
 SELECT pg_get_functiondef('public.platform_root_native_booking_completion_preview(text,text,uuid,timestamptz)'::regprocedure) INTO STRICT d;
 d:=platform_private.friend_booking_bonus_replace_once(d,$a$'position',p.position,'gender',p.gender,$a$,
  $a$'position',p.position,'friendName',(SELECT f.display_name FROM %1$I.members f WHERE f.id=p.friend_member_id),'gender',p.gender,$a$);
 EXECUTE d;
END $root_display$;
NOTIFY pgrst,'reload schema';
