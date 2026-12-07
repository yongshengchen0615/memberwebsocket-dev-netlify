-- A source's own label is independent of adoption and of LINE configuration.
CREATE TABLE platform_private.merchant_frontdesk_source_labels (
 tenant_id uuid PRIMARY KEY REFERENCES platform_private.tenants(id) ON DELETE CASCADE,
 display_name text NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 60
   AND display_name=btrim(display_name) AND display_name !~ '[[:cntrl:]]' AND display_name !~ '^[[:space:]]*$'),
 display_name_version integer NOT NULL CHECK (display_name_version>0)
);
REVOKE ALL ON TABLE platform_private.merchant_frontdesk_source_labels FROM PUBLIC,anon,authenticated,service_role;

DO $patch$
DECLARE src text;
  route_branch constant text:=$body$
 IF p_action='label.save' THEN
  -- Serialize assignment and settings permission changes before the write.
  IF NOT coalesce((initial->>'isSource')::boolean,false) OR
     p_source_version IS DISTINCT FROM (initial->>'version')::integer THEN
    RAISE EXCEPTION 'PLATFORM_CONFLICT';
  END IF;
  PERFORM platform_private.require_operator_action(p_actor,p_tenant_id,p_issued_at,'frontdesk.manage');
  named:=btrim(p_display_name);
  IF named IS NULL OR char_length(named) NOT BETWEEN 1 AND 60 OR named ~ '[[:cntrl:]]' OR named ~ '^[[:space:]]*$'
  THEN RAISE EXCEPTION 'MERCHANT_SHARED_FRONTDESK_DISPLAY_NAME_INVALID'; END IF;
  IF p_display_name_version IS DISTINCT FROM coalesce(own_label.display_name_version,0)
  THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
  INSERT INTO platform_private.merchant_frontdesk_source_labels(tenant_id,display_name,display_name_version)
   VALUES(p_tenant_id,named,nextval('platform_private.shared_frontdesk_display_name_revision'))
   ON CONFLICT(tenant_id) DO UPDATE SET display_name=excluded.display_name,display_name_version=excluded.display_name_version
   RETURNING * INTO own_label;
  INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
  VALUES(p_actor,p_tenant_id,'MERCHANT_SHARED_FRONTDESK_SOURCE_LABEL_UPDATED',
    jsonb_build_object('displayNameVersion',own_label.display_name_version,'sourceVersion',p_source_version));
  RETURN initial||jsonb_build_object('displayName',own_label.display_name,'displayNameVersion',own_label.display_name_version);
 END IF;
$body$;
  read_own constant text:=$body$
 IF coalesce((initial->>'isSource')::boolean,false) THEN
  SELECT * INTO own_label FROM platform_private.merchant_frontdesk_source_labels WHERE tenant_id=p_tenant_id;
  IF p_action='get' THEN
   RETURN initial||jsonb_build_object('displayName',own_label.display_name,'displayNameVersion',coalesce(own_label.display_name_version,0));
  END IF;
 END IF;
$body$;
BEGIN
 SELECT pg_get_functiondef('public.platform_merchant_frontdesk_labeled_choice(text,uuid,timestamptz,text,boolean,integer,text,integer)'::regprocedure) INTO STRICT src;
 IF position('IF p_action=''save'' THEN' IN src)=0 OR position('IF p_action=''get'' THEN' IN src)=0
    OR position('prior platform_private.merchant_frontdesk_shared_choices;' IN src)=0
    OR position('p_action NOT IN (''get'',''save'')' IN src)=0
 THEN RAISE EXCEPTION 'FRONTDESK_SOURCE_LABEL_CHOICE_CONTRACT'; END IF;
 src:=replace(src,'prior platform_private.merchant_frontdesk_shared_choices;','prior platform_private.merchant_frontdesk_shared_choices; own_label platform_private.merchant_frontdesk_source_labels;');
 src:=replace(src,'p_action NOT IN (''get'',''save'')','p_action NOT IN (''get'',''save'',''label.save'')');
 src:=replace(src,'IF p_action=''save'' THEN','IF p_action IN (''save'',''label.save'') THEN');
 src:=replace(src,'IF p_action=''get'' THEN',read_own||route_branch||'IF p_action=''get'' THEN');
 EXECUTE src;

 SELECT pg_get_functiondef('public.platform_frontdesk_technician_workspace(uuid,text,text,timestamptz,text,jsonb)'::regprocedure) INTO STRICT src;
 IF position('platform_frontdesk_request(p_tenant_id,p_actor,p_channel_id,p_issued_at,''sync.status''' IN src)=0
 OR position('platform_private.frontdesk_rejection_defaults()));' IN src)=0
 THEN RAISE EXCEPTION 'FRONTDESK_SOURCE_LABEL_WORKSPACE_CONTRACT'; END IF;
 EXECUTE replace(src,'platform_private.frontdesk_rejection_defaults()));',$ret$platform_private.frontdesk_rejection_defaults()))
  ||case when p_action='booking.technicians' then coalesce((
    select jsonb_build_object('sourceStoreDisplayName',coalesce(l.display_name,t.name))
    from platform_private.merchant_frontdesk_shared_source s
    left join platform_private.merchant_frontdesk_source_labels l on l.tenant_id=s.tenant_id
    where s.singleton and s.tenant_id=t.id
  ),'{}'::jsonb) else '{}'::jsonb end;$ret$);
END $patch$;
NOTIFY pgrst,'reload schema';
