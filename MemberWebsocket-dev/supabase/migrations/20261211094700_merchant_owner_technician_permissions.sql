-- Scope both technician reads and writes for the original merchant applicant.
-- Root-native workbench RPCs keep their separate platform authority.
do $patch$
declare
 d text;
 owner_anchor constant text := '  t:=platform_private.require_merchant_access(p_actor,p_tenant_id,p_issued_at);';
 settings_state constant text := '''canEditSettings'',t.owner_line_user_id=p_actor,';
 leave_state constant text := '  may_write:=true;';
begin
 select pg_get_functiondef('platform_private.operator_technician_admin_impl(text,uuid,timestamptz,text,jsonb,uuid)'::regprocedure) into strict d;
 if length(d)-length(replace(d,owner_anchor,''))<>length(owner_anchor)
    or length(d)-length(replace(d,settings_state,''))<>length(settings_state)
 then raise exception 'OWNER_TECHNICIAN_ROSTER_CONTRACT_CHANGED';end if;
 d:=replace(d,owner_anchor,owner_anchor||$scope$
  if not platform_private.merchant_owner_permission_allows(p_actor,p_tenant_id,array['booking'])
  then raise exception 'BUSINESS_FORBIDDEN';end if;
$scope$);
 d:=replace(d,settings_state,$setting$'canEditSettings',t.owner_line_user_id=p_actor
   and platform_private.merchant_owner_permission_allows(p_actor,p_tenant_id,array['booking'],array['booking.roster']),$setting$);
 execute d;

 select pg_get_functiondef('public.platform_admin_technician_availability(text,uuid,timestamptz,uuid,text,jsonb)'::regprocedure) into strict d;
 if length(d)-length(replace(d,owner_anchor,''))<>length(owner_anchor)
 then raise exception 'OWNER_TECHNICIAN_AVAILABILITY_CONTRACT_CHANGED';end if;
 execute replace(d,owner_anchor,owner_anchor||$scope$
  if not platform_private.merchant_owner_permission_allows(p_actor,p_tenant_id,array['booking'])
  then raise exception 'BUSINESS_FORBIDDEN';end if;
$scope$);

 select pg_get_functiondef('public.platform_admin_technician_leave_policy(text,uuid,timestamptz,text,jsonb)'::regprocedure) into strict d;
 if length(d)-length(replace(d,leave_state,''))<>length(leave_state)
 then raise exception 'OWNER_TECHNICIAN_LEAVE_CONTRACT_CHANGED';end if;
 execute replace(d,leave_state,$leave$
  if not platform_private.merchant_owner_permission_allows(p_actor,p_tenant_id,array['booking'])
  then raise exception 'BUSINESS_FORBIDDEN';end if;
  may_write:=platform_private.merchant_owner_permission_allows(p_actor,p_tenant_id,array['booking'],array['booking.roster']);
  if p_action='save' and not may_write then raise exception 'BUSINESS_FORBIDDEN';end if;
$leave$);
end $patch$;
