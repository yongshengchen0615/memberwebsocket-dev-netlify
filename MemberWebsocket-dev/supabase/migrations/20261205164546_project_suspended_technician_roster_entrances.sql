-- The review queue is scoped to the current LINE Login Channel. Its separate
-- roster projection also serves existing bindings on a previous channel.
-- Expose only the boolean needed for removal, never the old channel or proof.
CREATE FUNCTION pg_temp.project_suspended_technician_entrance(target regprocedure, account_alias text)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $install$
DECLARE body text; anchor text; replacement text;
BEGIN
 SELECT pg_get_functiondef(target) INTO STRICT body;
 anchor:=format('''assignable'',%1$I.technician_id is null)',account_alias);
 replacement:=anchor||format(
  ' || case when %1$I.technician_id is not null and %1$I.status=''suspended'' then jsonb_build_object(''entranceSuspended'',true) else ''{}''::jsonb end',
  account_alias);
 IF length(body)-length(replace(body,anchor,''))<>length(anchor) THEN
  RAISE EXCEPTION 'TECHNICIAN_ROSTER_ENTRANCE_PROJECTION_CONTRACT_CHANGED: %',target;
 END IF;
 EXECUTE replace(body,anchor,replacement);
END $install$;

SELECT pg_temp.project_suspended_technician_entrance(
 'public.platform_technician_admin(text,uuid,timestamptz,text,jsonb)'::regprocedure,'a');

-- Native root reads the same tenant-scoped account projection.
SELECT pg_temp.project_suspended_technician_entrance(
 'public.platform_root_native_technician_review_read(text,text)'::regprocedure,'acct');
