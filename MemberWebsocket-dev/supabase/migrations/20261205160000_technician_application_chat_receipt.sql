-- Only the request that actually creates an application or reopens it for
-- review may send a chat receipt. Keep the deployed applicant lock and OA,
-- tenant, identity and schedule guards within the original RPC.
do $patch$
declare definition text; old_parts text[]; new_parts text[]; i integer;
begin
 select pg_get_functiondef('public.platform_technician_request(uuid,text,text,timestamptz,text,jsonb)'::regprocedure)
 into strict definition;
 old_parts:=array[
  'v_name text; projection jsonb;',
  $insert$values(t.id,p_channel_id,p_actor,v_name,cfg->>'messagingChannelId',(cfg->>'identityRevision')::integer) returning * into s;$insert$,
  $reapply$where id=s.id returning * into s;
  elsif s.status in ('suspended','rejected')$reapply$,
  $response$'version',case when tech_id is not null then encode(sha256(convert_to(projection::text,'UTF8')),'hex') end);$response$
 ];
 new_parts:=array[
  old_parts[1]||' application_submitted boolean:=false;',
  old_parts[2]||E'\n   application_submitted:=true;',
  $reapply$where id=s.id returning * into s;
   application_submitted:=true;
  elsif s.status in ('suspended','rejected')$reapply$,
  $response$'version',case when tech_id is not null then encode(sha256(convert_to(projection::text,'UTF8')),'hex') end)
  ||case when p_action='apply' then jsonb_build_object('applicationSubmitted',application_submitted)
    else '{}'::jsonb end;$response$
 ];
 for i in 1..array_length(old_parts,1) loop
  if length(definition)-length(replace(definition,old_parts[i],''))<>length(old_parts[i])
    then raise exception 'TECHNICIAN_APPLICATION_CHAT_CONTRACT';end if;
  definition:=replace(definition,old_parts[i],new_parts[i]);
 end loop;
 execute definition;
end $patch$;
notify pgrst,'reload schema';
