-- The existing edit core serves both authorized desk entrances and both the
-- slot preview and save. Validate against the booking tenant's locked settings
-- and service records, not a client-supplied limit or category label.
do $patch$
declare src text; patch record;
begin
 select pg_get_functiondef('platform_private.frontdesk_booking_edit_core(uuid,text,text,timestamptz,text,jsonb)'::regprocedure) into strict src;
 for patch in select * from (values
  ($a$ audit_id bigint;$a$,
   $b$ audit_id bigint;
   service_type_key text; service_type_keys text[]; has_addon boolean; has_standard boolean;$b$),
  ($a$'type',service_type,'durationMinutes'$a$,
   $b$'type',coalesce(nullif(btrim(service_type),''),case when left(description,9)='__TYPE__:' then btrim(substr(description,10)) end),'requiresCompanionService',requires_companion_service,'durationMinutes'$b$),
  ($a$if party>cfg.max_party_size and party<>b.party_size then raise exception 'INVALID_BOOKING_PARTICIPANTS';end if;$a$,
   $b$if party>cfg.max_party_size then raise exception 'FRONTDESK_EDIT_PARTY_LIMIT';end if;$b$),
  ($a$normalized:='[]'; wire_items:='[]'; person_min:=0;$a$,
   $b$normalized:='[]'; wire_items:='[]'; person_min:=0;
  service_type_keys:='{}'; has_addon:=false; has_standard:=false;$b$),
  ($a$k.deleted_at,k.duration_minutes,k.price_amount,$a$,
   $b$k.deleted_at,k.duration_minutes,k.price_amount,k.service_type,k.description,k.requires_companion_service,$b$),
  ($a$   normalized:=normalized||jsonb_build_object('serviceId',sv.id,$a$,
   $b$   service_type_key:=nullif(lower(regexp_replace(coalesce(nullif(btrim(sv.service_type),''),case when left(sv.description,9)='__TYPE__:' then substr(sv.description,10) end),'^[[:space:]]+|[[:space:]]+$','','g')),'');
   if service_type_key is not null then
    if service_type_key=any(service_type_keys) then raise exception 'FRONTDESK_EDIT_DUPLICATE_SERVICE_TYPE';end if;
    service_type_keys:=array_append(service_type_keys,service_type_key);
   end if;
   has_addon:=has_addon or coalesce(sv.requires_companion_service,false);
   has_standard:=has_standard or not coalesce(sv.requires_companion_service,false);
   normalized:=normalized||jsonb_build_object('serviceId',sv.id,$b$),
  ($a$  select jsonb_agg(jsonb_build_object('serviceId',x->'serviceId','quantity',x->'quantity')$a$,
   $b$  if has_addon and not has_standard then raise exception 'FRONTDESK_EDIT_ADDON_REQUIRES_SERVICE';end if;
  select jsonb_agg(jsonb_build_object('serviceId',x->'serviceId','quantity',x->'quantity')$b$)
 ) v(before_sql,after_sql) loop
  if length(src)-length(replace(src,patch.before_sql,''))<>length(patch.before_sql) then
   raise exception 'FRONTDESK_EDIT_MEMBER_PARITY_CONTRACT';
  end if;
  src:=replace(src,patch.before_sql,patch.after_sql);
 end loop;
 execute src;
end $patch$;
