-- Tenant/role checks remain in the original merchant RPC.
do $patch$
declare
 f text;
 old_return constant text := '''applications'',applications,''technicians'',sources)';
 new_return constant text := $projection$'applications',applications,'technicians',sources,
  'rosterLineAccounts',case when p_action='get' then
   coalesce((
   select jsonb_agg(jsonb_build_object('id',a.id,
    'displayName',case when btrim(a.display_name) ~* '^U[0-9a-f]{32}$' then null else a.display_name end,
    'technicianId',a.technician_id,'assignable',a.technician_id is null) order by a.display_name,a.id)
   from platform_private.technician_applications a where a.tenant_id=t.id and
    (a.technician_id is not null or (cfg->'enabled'='true'::jsonb and a.status='approved'
     and a.login_channel_id=cfg->>'loginChannelId' and a.proof_channel_id=cfg->>'messagingChannelId'
     and a.proof_revision::text=cfg->>'identityRevision'))
  ),'[]'::jsonb) else '[]'::jsonb end)$projection$;
begin
 select pg_get_functiondef('public.platform_technician_admin(text,uuid,timestamptz,text,jsonb)'::regprocedure) into strict f;
 if (length(f)-length(replace(f,old_return,'')))/length(old_return)<>1
 then raise exception 'TECHNICIAN_ROSTER_PROJECTION_BASE_MISMATCH'; end if;
 execute replace(f,old_return,new_return);
end
$patch$;
