-- Require the bound LINE entrance to be suspended before removing its roster row.
-- Retain the existing roster/primary/booking checks,
-- request replay, row locks and authorization for normal and root managers.
CREATE FUNCTION pg_temp.allow_linked_technician_direct_removal(target regprocedure, root_route boolean)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $install$
DECLARE body text; marker text;
 old_decl constant text:='link uuid;';
 old_select constant text:='select id into link from platform_private.technician_applications';
 old_link constant text:='if p_action=''roster.unlink'' and link is distinct from p_expected_application_id then';
 old_guard constant text:='if active then raise exception ''TECHNICIAN_MUST_BE_DISABLED'';end if;';
 old_update constant text:='set removed_at=clock_timestamp(),updated_at=clock_timestamp()';
 root_input constant text:='(p_action=''roster.unlink'') IS DISTINCT FROM (p_expected_application_id IS NOT NULL)';
BEGIN
  SELECT pg_get_functiondef(target) INTO STRICT body;
  FOREACH marker IN ARRAY ARRAY[old_decl,old_select,old_link,old_guard,old_update]
  LOOP
   IF length(body)-length(replace(body,marker,''))<>length(marker) THEN
    RAISE EXCEPTION 'LINKED_TECHNICIAN_DIRECT_REMOVAL_CONTRACT_CHANGED: %',target;
   END IF;
  END LOOP;
  IF root_route THEN
   IF length(body)-length(replace(body,root_input,''))<>length(root_input) THEN
    RAISE EXCEPTION 'ROOT_LINKED_TECHNICIAN_DIRECT_REMOVAL_CONTRACT_CHANGED';
   END IF;
   body:=replace(body,root_input,'(p_action=''roster.unlink'' AND p_expected_application_id IS NULL)');
  END IF;
  body:=replace(body,old_decl,'link uuid; link_status text;');
  body:=replace(body,old_select,'select id,status into link,link_status from platform_private.technician_applications');
  body:=replace(body,old_link,'if p_expected_application_id is not null and link is distinct from p_expected_application_id then');
  body:=replace(body,old_guard,$guard$if link is not null and link_status is distinct from 'suspended' then
   raise exception 'TECHNICIAN_ENTRANCE_MUST_BE_SUSPENDED';
  end if;
  if active and (link is null or p_expected_application_id is null) then
   raise exception 'TECHNICIAN_MUST_BE_DISABLED';
  end if;$guard$);
  body:=replace(body,old_update,'set is_active=false,removed_at=clock_timestamp(),updated_at=clock_timestamp()');
  EXECUTE body;
END $install$;

SELECT pg_temp.allow_linked_technician_direct_removal(
 'public.platform_technician_roster_lifecycle(text,uuid,timestamptz,text,uuid,timestamptz,uuid,uuid)'::regprocedure,false);

-- Apply the same locked authorization and booking checks on native root.
SELECT pg_temp.allow_linked_technician_direct_removal(
 'public.platform_root_native_technician_roster_lifecycle(text,text,text,uuid,timestamptz,uuid,uuid)'::regprocedure,true);
