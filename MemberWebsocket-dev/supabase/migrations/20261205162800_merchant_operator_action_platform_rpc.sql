-- Central platform RPCs (rather than tenant PostgREST routes) already hold the
-- same tenant-row lock used by root review. Check action scope before replay
-- or mutations under that lock. Owner checks remain with their existing guards.
create function platform_private.require_operator_action(p_actor text,p_tenant_id uuid,p_issued_at timestamptz,p_permission text)
returns void language plpgsql set search_path='' as $fn$
declare effective jsonb;
begin
 if p_permission is null then return;end if;
 if exists(select 1 from platform_private.tenants where id=p_tenant_id and owner_line_user_id=p_actor)
 then return;end if;
 effective:=public.platform_operator_authorization(p_actor,p_tenant_id,p_issued_at);
 if effective is null or (effective ? '_actionGrants' and not (effective->'_actionGrants' ? p_permission))
 then raise exception 'BUSINESS_FORBIDDEN';end if;
end $fn$;
revoke all on function platform_private.require_operator_action(text,uuid,timestamptz,text)
 from public,anon,authenticated;
grant execute on function platform_private.require_operator_action(text,uuid,timestamptz,text) to service_role;

do $patch$
declare target record; src text;
begin
 for target in select * from (values
  ('public.platform_frontdesk_admin(text,uuid,timestamptz,text,jsonb)','t:=platform_private.require_frontdesk_settings_access(p_actor,p_tenant_id,p_issued_at);','case when p_action<>''get'' then ''frontdesk.manage'' end'),
  ('public.platform_frontdesk_replay(text,uuid,timestamptz,uuid,text,text)','perform platform_private.require_frontdesk_settings_access(p_actor,p_tenant_id,p_issued_at);','''frontdesk.manage'''),
  ('public.platform_frontdesk_share_save(text,uuid,timestamptz,text,boolean,uuid,text)','source:=platform_private.require_frontdesk_settings_access(p_actor,p_tenant_id,p_issued_at);','''frontdesk.manage'''),
  ('public.platform_frontdesk_default_opt_in(text,uuid,timestamptz,integer,uuid,text,text,text,boolean)','t:=platform_private.require_frontdesk_settings_access(p_actor,p_tenant_id,p_issued_at);','''frontdesk.manage'''),
  ('public.platform_frontdesk_borrowed_opt_in(text,uuid,timestamptz,integer,uuid,text,text,text,boolean,uuid)','t:=platform_private.require_frontdesk_settings_access(p_actor,p_tenant_id,p_issued_at);','''frontdesk.manage'''),
  ('public.platform_merchant_frontdesk_shared_choice(text,uuid,timestamptz,text,boolean,integer)','t:=platform_private.require_frontdesk_settings_access(p_actor,p_tenant_id,p_issued_at);','case when p_action=''save'' then ''frontdesk.manage'' end'),
  ('public.platform_technician_admin(text,uuid,timestamptz,text,jsonb)',' select * into existing_route from platform_private.technician_routes where tenant_id=t.id for update;','case when p_action<>''get'' then ''booking.roster'' end'),
  ('public.platform_admin_technician_availability(text,uuid,timestamptz,uuid,text,jsonb)',' perform pg_advisory_xact_lock(hashtextextended(''technician:availability:''||t.id::text||'':''||p_technician_id::text,0));','case when p_action<>''get'' then ''booking.roster'' end'),
  ('public.platform_technician_roster_lifecycle(text,uuid,timestamptz,text,uuid,timestamptz,uuid,uuid)',' perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));','!before!''booking.roster'''),
  ('public.platform_technician_review_provisioning(text,uuid,timestamptz,text,jsonb)',' current_admin:=public.platform_technician_admin(p_actor,p_tenant_id,p_issued_at,''get'',''{}''::jsonb);','case when p_action=''approve'' then ''booking.roster'' end')
 ) as targets(signature,anchor,permission) where permission is not null
 loop
  src:=pg_get_functiondef(target.signature::regprocedure);
  if (length(src)-length(replace(src,target.anchor,'')))/length(target.anchor)<>1 then
   raise exception 'Operator action guard anchor changed: %',target.signature;
  end if;
  if starts_with(target.permission,'!before!') then
   execute replace(src,target.anchor,' perform platform_private.require_operator_action(p_actor,p_tenant_id,p_issued_at,'||substr(target.permission,9)||');'||E'\n'||target.anchor);
  else
   execute replace(src,target.anchor,target.anchor||E'\n perform platform_private.require_operator_action(p_actor,p_tenant_id,p_issued_at,'||target.permission||');');
  end if;
 end loop;
end $patch$;
