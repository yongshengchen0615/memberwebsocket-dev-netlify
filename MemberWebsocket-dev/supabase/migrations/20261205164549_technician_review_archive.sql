-- Archiving a review card neither deletes LINE identity nor clears suspension.
ALTER TABLE platform_private.technician_applications ADD COLUMN review_archived_at timestamptz;
ALTER TABLE platform_private.technician_applications ADD CONSTRAINT technician_review_archive_suspended
 CHECK (review_archived_at IS NULL OR (status='suspended' AND technician_id IS NULL AND NOT reapply_allowed));

CREATE FUNCTION platform_private.process_technician_review_archive(
 t platform_private.tenants, app platform_private.technician_applications,
 actor text, input jsonb, expires timestamptz
) RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $fn$
DECLARE result jsonb:=jsonb_build_object('applicationId',app.id,'archived',true);
BEGIN
 IF expires IS NOT NULL AND expires<=clock_timestamp() THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID';END IF;
 IF app.tenant_id IS DISTINCT FROM t.id THEN RAISE EXCEPTION 'TECHNICIAN_NOT_FOUND';END IF;
 IF app.status IS DISTINCT FROM 'suspended' THEN RAISE EXCEPTION 'TECHNICIAN_ENTRANCE_MUST_BE_SUSPENDED';END IF;
 IF app.technician_id IS NOT NULL THEN RAISE EXCEPTION 'PLATFORM_CONFLICT';END IF;
 IF app.review_archived_at IS NOT NULL AND input->'expectedVersion' = to_jsonb(app.version-1) THEN
  RETURN result;
 END IF;
 IF app.review_archived_at IS NOT NULL OR input->'expectedVersion' IS DISTINCT FROM to_jsonb(app.version)
 THEN RAISE EXCEPTION 'PLATFORM_CONFLICT';END IF;
 UPDATE platform_private.technician_applications SET review_archived_at=clock_timestamp(),
  version=version+1,reapply_allowed=false WHERE id=app.id AND tenant_id=t.id;
 INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
 VALUES(actor,t.id,'TECHNICIAN_APPLICATION_ARCHIVED',jsonb_build_object('applicationId',app.id));
 RETURN result;
END $fn$;
REVOKE ALL ON FUNCTION platform_private.process_technician_review_archive(
 platform_private.tenants,platform_private.technician_applications,text,jsonb,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION platform_private.process_technician_review_archive(
 platform_private.tenants,platform_private.technician_applications,text,jsonb,timestamptz) TO service_role;

CREATE FUNCTION pg_temp.review_archive_writer(target regprocedure, deadline text)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $installer$
DECLARE src text;
 disabled constant text:=E' elsif p_action=''review'' then\n  if cfg->''enabled'' is distinct from ''true''::jsonb then';
 root_disabled constant text:=E' IF p_action=''review'' THEN\n  if cfg->''enabled'' is distinct from ''true''::jsonb then';
 status_line constant text:='  status_value:=p_body->>''status'';';
 cfg_line text;
BEGIN
 src:=pg_get_functiondef(target);
 cfg_line:=CASE WHEN deadline='NULL' THEN disabled ELSE root_disabled END;
 IF length(src)-length(replace(src,cfg_line,''))<>length(cfg_line)
  OR length(src)-length(replace(src,status_line,''))<>length(status_line)
 THEN RAISE EXCEPTION 'TECHNICIAN_REVIEW_ARCHIVE_CONTRACT_CHANGED: %',target;END IF;
 src:=replace(src,cfg_line,replace(cfg_line,'if cfg->','if p_body->>''status'' is distinct from ''archived'' and cfg->'));
 EXECUTE replace(src,status_line,status_line||E'\n'||
   '  IF status_value=''archived'' THEN RETURN platform_private.process_technician_review_archive(t,s,p_actor,p_body,'||deadline||');END IF;'||E'\n'||
   '  IF s.review_archived_at IS NOT NULL THEN RAISE EXCEPTION ''TECHNICIAN_NOT_FOUND'';END IF;');
END $installer$;

-- The review card requests the same roster transaction with a distinct
-- idempotency fingerprint. Only this action also archives the linked card;
-- existing remove/unlink callers and their replay keys are unchanged.
CREATE FUNCTION pg_temp.review_archive_roster_writer(target regprocedure)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $installer$
DECLARE src text; header text; marker text;
 decl constant text:='link uuid; link_status text;';
 fingerprint constant text:='p_expected_application_id)::text,''UTF8''))';
 unlink constant text:='set technician_id=null,version=version+1 where id=link;';
BEGIN
 src:=pg_get_functiondef(target);
 header:=substring(src from '(?i)begin\s+if p_action is null');
 IF header IS NULL THEN RAISE EXCEPTION 'TECHNICIAN_REVIEW_ARCHIVE_ROSTER_CONTRACT_CHANGED: %',target;END IF;
 FOREACH marker IN ARRAY ARRAY[header,decl,fingerprint,unlink] LOOP
  IF length(src)-length(replace(src,marker,''))<>length(marker)
  THEN RAISE EXCEPTION 'TECHNICIAN_REVIEW_ARCHIVE_ROSTER_CONTRACT_CHANGED: %',target;END IF;
 END LOOP;
 src:=replace(src,decl,decl||' from_review boolean:=p_action=''roster.remove-review'';');
 src:=replace(src,header,$setup$BEGIN
 IF from_review THEN
  IF p_expected_application_id IS NULL THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT';END IF;
  p_action:='roster.remove';
 END IF;
 IF p_action is null$setup$);
 src:=replace(src,fingerprint,$hash$p_expected_application_id)::text||CASE WHEN from_review THEN ':review' ELSE '' END,'UTF8'))$hash$);
 EXECUTE replace(src,unlink,$write$set technician_id=null,version=version+1,
   review_archived_at=CASE WHEN from_review THEN clock_timestamp() ELSE review_archived_at END,
   reapply_allowed=CASE WHEN from_review THEN false ELSE reapply_allowed END where id=link;$write$);
END $installer$;

CREATE FUNCTION pg_temp.review_archive_projection(target regprocedure, channel_anchor text, roster_anchor text, roster_replacement text)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $installer$
DECLARE src text;
BEGIN
 src:=pg_get_functiondef(target);
 IF length(src)-length(replace(src,channel_anchor,''))<>length(channel_anchor)
  OR length(src)-length(replace(src,roster_anchor,''))<>length(roster_anchor)
 THEN RAISE EXCEPTION 'TECHNICIAN_REVIEW_ARCHIVE_READ_CONTRACT_CHANGED: %',target;END IF;
 src:=replace(src,channel_anchor,replace(channel_anchor,';', ' AND review_archived_at IS NULL;'));
 EXECUTE replace(src,roster_anchor,roster_replacement);
END $installer$;

SELECT pg_temp.review_archive_writer('public.platform_technician_admin(text,uuid,timestamptz,text,jsonb)'::regprocedure,'NULL');
SELECT pg_temp.review_archive_roster_writer('public.platform_technician_roster_lifecycle(text,uuid,timestamptz,text,uuid,timestamptz,uuid,uuid)'::regprocedure);
SELECT pg_temp.review_archive_projection('public.platform_technician_admin(text,uuid,timestamptz,text,jsonb)'::regprocedure,
 $q$where a.tenant_id=t.id and a.login_channel_id=cfg->>'loginChannelId';$q$,
 $q$''id'',id,''name'',name,''active'',is_active)$q$, $q$''id'',id,''name'',name,''active'',is_active,''updatedAt'',updated_at)$q$);

-- Native review surfaces.
SELECT pg_temp.review_archive_writer('platform_private.root_native_technician_review_apply(platform_private.tenants,text,timestamptz,text,jsonb)'::regprocedure,'p_expires');
SELECT pg_temp.review_archive_roster_writer('public.platform_root_native_technician_roster_lifecycle(text,text,text,uuid,timestamptz,uuid,uuid)'::regprocedure);
SELECT pg_temp.review_archive_projection('public.platform_root_native_technician_review_read(text,text)'::regprocedure,
 $q$WHERE app.tenant_id=t.id AND app.login_channel_id=cfg->>'loginChannelId';$q$,
 $q$'id',id,'name',name,'active',is_active)$q$, $q$'id',id,'name',name,'active',is_active,'updatedAt',updated_at)$q$);
NOTIFY pgrst,'reload schema';
