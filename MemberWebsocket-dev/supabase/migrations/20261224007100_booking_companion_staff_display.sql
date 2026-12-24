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
 -- A linked companion may never take the first member's position. This
 -- boolean reflects persisted selection, including a removed friend's null
 -- FK, not a display name or a caller-supplied participant identifier.
 d:=platform_private.friend_booking_bonus_replace_once(d,$a$ audit_id bigint;$a$,
  $a$ audit_id bigint; companion_owner_locked boolean:=false;$a$);
 d:=platform_private.friend_booking_bonus_replace_once(d,$a$ before_rows:=platform_private.frontdesk_edit_sources(s,bid);$a$,
  $a$ before_rows:=platform_private.frontdesk_edit_sources(s,bid);
 execute format('select exists(select from %I.booking_participants where booking_id=$1 and (companion_selected or friend_member_id is not null))',s)
  into companion_owner_locked using bid;$a$);
 d:=platform_private.friend_booking_bonus_replace_once(d,$a$'primaryRequired',cfg.require_primary_technician,$a$,
  $a$'companionOwnerLocked',companion_owner_locked,'primaryRequired',cfg.require_primary_technician,$a$);
 d:=platform_private.friend_booking_bonus_replace_once(d,
  $a$ mapped:=exists(select 1 from jsonb_array_elements(p_body->'participants') j where j ? 'sourcePosition');$a$,
  $a$ mapped:=exists(select 1 from jsonb_array_elements(p_body->'participants') j where j ? 'sourcePosition');
 if companion_owner_locked and mapped and not exists(select 1 from jsonb_array_elements(p_body->'participants') j
  where j->>'position'='1' and j->>'sourcePosition'='1') then
  raise exception 'FRONTDESK_COMPANION_OWNER_REQUIRED';
 end if;$a$);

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
