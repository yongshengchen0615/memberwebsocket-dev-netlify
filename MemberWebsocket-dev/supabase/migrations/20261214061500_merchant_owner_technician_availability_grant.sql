-- Merchant-side schedule/leave mutations must honor an explicitly restricted
-- original applicant, just as they already honor explicit co-admin grants.
-- Read-only roster data, root workbench and technician self-service stay separate.
do $owner_availability$
declare definition text;
begin
 select pg_get_functiondef('public.platform_admin_technician_availability(text,uuid,timestamptz,uuid,text,jsonb)'::regprocedure)
 into strict definition;
 definition:=platform_private.booking_roster_replace_once(definition,
  $anchor$  t:=platform_private.require_merchant_access(p_actor,p_tenant_id,p_issued_at);$anchor$,
  $guard$  t:=platform_private.require_merchant_access(p_actor,p_tenant_id,p_issued_at);
  if p_action<>'get' and not platform_private.merchant_owner_permission_allows(
    p_actor,p_tenant_id,array['booking'],array['booking.roster'])
  then raise exception 'BUSINESS_FORBIDDEN';end if;$guard$);
 execute definition;
end $owner_availability$;
