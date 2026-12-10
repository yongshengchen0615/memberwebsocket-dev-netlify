-- Grant only the listed operations. Keep existing broad grants, tenant locks,
-- root-role checks and compare-and-swap behavior. No existing grants are re-written.
DO $migration$
DECLARE
 d text;
 allow_anchor constant text := '''frontdesk.manage'',''testing.manage''';
 preserve_anchor constant text := '  if jsonb_typeof(new_features)<>''object'' or not exists(select 1 from jsonb_each(new_features))';
 guard_anchor constant text := 'if effective is null or (effective ? ''_actionGrants'' and not (effective->''_actionGrants'' ? p_permission))';
 admin_signature constant text := 'CREATE OR REPLACE FUNCTION public.platform_technician_admin(p_actor text, p_tenant_id uuid, p_issued_at timestamp with time zone, p_action text, p_body jsonb)';
 admin_gate constant text := 'perform platform_private.require_operator_action(p_actor,p_tenant_id,p_issued_at,case when p_action<>''get'' then ''booking.roster'' end);';
 provision_gate constant text := 'perform platform_private.require_operator_action(p_actor,p_tenant_id,p_issued_at,case when p_action=''approve'' then ''booking.roster'' end);';
 provision_creation constant text := 'created:=public.platform_technician_admin(p_actor,p_tenant_id,p_issued_at,''roster.create'',';
 provision_args constant text := '''serviceIds'',p_body#>''{roster,serviceIds}'',''isActive'',true));';
BEGIN
 SELECT pg_get_functiondef('public.platform_root_review_merchant_operator(text,uuid,text,integer,text,jsonb)'::regprocedure) INTO STRICT d;
 IF length(d)-length(replace(d,allow_anchor,''))<>length(allow_anchor)
    OR length(d)-length(replace(d,preserve_anchor,''))<>length(preserve_anchor)
 THEN RAISE EXCEPTION 'OPERATOR_LISTED_ROOT_CONTRACT_CHANGED'; END IF;
 d:=replace(d,allow_anchor,allow_anchor||$allow$,
   'membership.tiers','membership.terms','membership.records','membership.records-scoped',
   'events.tiers','events.services','events.amount','events.party','events.validity',
   'calendar.tiers','calendar.services','calendar.amount','calendar.party',
   'booking.messages','booking.risk','booking.customer','booking.technician-review'$allow$);
 d:=replace(d,preserve_anchor,$preserve$
  -- An old detailed-grant form does not know the new member-record marker.
  -- Keep any previously explicit read decision until an aware form changes it.
  if new_features->>'membership'='true' and g.action_grants ? 'membership.records-scoped'
     and new_actions is not null and not (new_actions ? 'membership.records-scoped') then
   select jsonb_agg(value order by value) into new_actions from jsonb_array_elements(
    (new_actions - 'membership.records') || case when g.action_grants ? 'membership.records'
      then '["membership.records-scoped","membership.records"]'::jsonb
      else '["membership.records-scoped"]'::jsonb end);
  end if;
  if new_actions ? 'booking.technician-review' and t.features->'technician'='false'::jsonb
  then raise exception 'PLATFORM_INVALID_ENTITLEMENTS'; end if;
$preserve$||preserve_anchor);
 EXECUTE d;

 SELECT pg_get_functiondef('platform_private.require_operator_action(text,uuid,timestamptz,text)'::regprocedure) INTO STRICT d;
 IF length(d)-length(replace(d,guard_anchor,''))<>length(guard_anchor)
 THEN RAISE EXCEPTION 'OPERATOR_LISTED_GUARD_CONTRACT_CHANGED'; END IF;
 EXECUTE replace(d,guard_anchor,$scope$if effective is null or (effective ? '_actionGrants'
   and not (effective->'_actionGrants' ? p_permission)
   and not (p_permission='booking.technician-review' and effective->'_actionGrants' ? 'booking.roster'))$scope$);

 -- The private implementation can receive a provisioning context only
 -- from trusted server code. The public RPC never accepts this parameter.
 SELECT pg_get_functiondef('public.platform_technician_admin(text,uuid,timestamptz,text,jsonb)'::regprocedure) INTO STRICT d;
 IF length(d)-length(replace(d,admin_signature,''))<>length(admin_signature)
   OR length(d)-length(replace(d,admin_gate,''))<>length(admin_gate)
 THEN RAISE EXCEPTION 'OPERATOR_LISTED_TECH_CONTRACT_CHANGED'; END IF;
 d:=replace(d,admin_signature,'CREATE OR REPLACE FUNCTION platform_private.operator_technician_admin_impl(p_actor text, p_tenant_id uuid, p_issued_at timestamp with time zone, p_action text, p_body jsonb, p_review_application_id uuid)');
 d:=replace(d,admin_gate,$tech$if p_review_application_id is not null and (
   p_action is distinct from 'roster.create' or p_body->>'applicantId' is distinct from p_review_application_id::text
   or p_body->'isActive' is distinct from 'true'::jsonb
   or not exists(select 1 from platform_private.technician_applications a
                 where a.id=p_review_application_id and a.tenant_id=p_tenant_id
                   and a.status='approved' and a.technician_id is null))
 then raise exception 'BUSINESS_FORBIDDEN'; end if;
 perform platform_private.require_operator_action(p_actor,p_tenant_id,p_issued_at,
   case when p_action='review' or p_review_application_id is not null then 'booking.technician-review'
        when p_action<>'get' then 'booking.roster' end);$tech$);
 EXECUTE d;

 SELECT pg_get_functiondef('public.platform_technician_review_provisioning(text,uuid,timestamptz,text,jsonb)'::regprocedure) INTO STRICT d;
 IF length(d)-length(replace(d,provision_gate,''))<>length(provision_gate)
    OR length(d)-length(replace(d,provision_creation,''))<>length(provision_creation)
    OR length(d)-length(replace(d,provision_args,''))<>length(provision_args)
 THEN RAISE EXCEPTION 'OPERATOR_LISTED_PROVISIONING_CONTRACT_CHANGED'; END IF;
 d:=replace(d,provision_gate,'perform platform_private.require_operator_action(p_actor,p_tenant_id,p_issued_at,case when p_action=''approve'' then ''booking.technician-review'' end);');
 d:=replace(d,provision_creation,'created:=platform_private.operator_technician_admin_impl(p_actor,p_tenant_id,p_issued_at,''roster.create'',');
 d:=replace(d,provision_args,'''serviceIds'',p_body#>''{roster,serviceIds}'',''isActive'',true),app_id);');
 EXECUTE d;
END $migration$;

REVOKE ALL ON FUNCTION platform_private.operator_technician_admin_impl(text,uuid,timestamptz,text,jsonb,uuid)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION platform_private.operator_technician_admin_impl(text,uuid,timestamptz,text,jsonb,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.platform_technician_admin(p_actor text,p_tenant_id uuid,p_issued_at timestamptz,p_action text,p_body jsonb)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path='' AS $fn$
 SELECT platform_private.operator_technician_admin_impl(p_actor,p_tenant_id,p_issued_at,p_action,p_body,null::uuid);
$fn$;
REVOKE ALL ON FUNCTION public.platform_technician_admin(text,uuid,timestamptz,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_technician_admin(text,uuid,timestamptz,text,jsonb) TO service_role;
-- Limit the guest-management grant to this existing confirmation transaction.
-- Do not turn it into a general booking.review grant in the shared guard.
DO $confirmation$
DECLARE
 d text;
 declaration constant text := 'b jsonb; authorized boolean;';
 auth_read constant text := '   IF public.platform_operator_authorization(p_actor,t.id,p_issued_at)->';
 auth_gate constant text := 'PERFORM platform_private.require_operator_action(p_actor,t.id,p_issued_at,''booking.review'');';
BEGIN
 SELECT pg_get_functiondef('public.platform_admin_confirm_booking(uuid,text,timestamptz,uuid,timestamptz,text)'::regprocedure) INTO STRICT d;
 IF length(d)-length(replace(d,declaration,''))<>length(declaration)
    OR length(d)-length(replace(d,auth_read,''))<>length(auth_read)
    OR length(d)-length(replace(d,auth_gate,''))<>length(auth_gate)
 THEN RAISE EXCEPTION 'OPERATOR_LISTED_CONFIRMATION_CONTRACT_CHANGED'; END IF;
 d:=replace(d,declaration,declaration||' effective jsonb;');
 d:=replace(d,auth_read,$read$   effective:=public.platform_operator_authorization(p_actor,t.id,p_issued_at);
   IF effective->$read$);
 d:=replace(d,auth_gate,$gate$PERFORM platform_private.require_operator_action(p_actor,t.id,p_issued_at,
      case when effective->'_actionGrants' ? 'booking.customer' then 'booking.customer'
           else 'booking.review' end);$gate$);
 EXECUTE d;
END $confirmation$;
NOTIFY pgrst,'reload schema';
