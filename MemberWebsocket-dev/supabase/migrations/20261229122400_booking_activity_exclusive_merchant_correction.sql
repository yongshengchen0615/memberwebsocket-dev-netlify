-- AC505-C13. Keep both ledger helpers private. Only the original service-only
-- merchant transaction, with its own active-admin check, may call them.
-- Extend the final installer so later approvals use the same contract.
DO $upgrade$
DECLARE
  installer regprocedure := 'platform_private.install_booking_activity_exclusive_multi_recipient(text)'::regprocedure;
  anchor text := E' END LOOP;\nEND;';
  extension text := $patch$
 -- AC505-C13: after the loop, including already installed merchants.
 d := format('%I.correct_completed_booking_request(uuid,timestamptz,text,text,text,jsonb,boolean,jsonb)',p_schema);
 IF NOT EXISTS (
  SELECT 1 FROM pg_catalog.pg_proc p
  WHERE p.oid=d::regprocedure AND p.proowner=current_user::regrole
    AND p.proconfig=ARRAY['search_path=""']
    AND has_function_privilege('service_role',p.oid,'EXECUTE')
    AND NOT has_function_privilege('anon',p.oid,'EXECUTE')
    AND NOT has_function_privilege('authenticated',p.oid,'EXECUTE')
    AND NOT EXISTS (
     SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
     WHERE a.grantee NOT IN (p.proowner,'service_role'::regrole)
    )
    AND strpos(p.prosrc,format($admin$if not exists(select 1 from %I.admins where line_user_id=p_actor and role='admin' and status='active') then raise exception 'ADMIN_REQUIRED'; end if;$admin$,p_schema))>0
    AND strpos(p.prosrc,format('platform_private.booking_activity_exclusive_correct_additional_awards(%L,b.id,p_actor,p_reason,p_request_id,context,result)',p_schema))>0
 ) THEN RAISE EXCEPTION 'BOOKING_MERCHANT_CORRECTION_CONTRACT_CHANGED'; END IF;
 IF NOT (SELECT p.prosecdef FROM pg_catalog.pg_proc p WHERE p.oid=d::regprocedure) THEN
  EXECUTE 'ALTER FUNCTION '||d||' SECURITY DEFINER';
 END IF;
$patch$;
  src text := pg_get_functiondef(installer);
  s text;
BEGIN
 IF strpos(src,'AC505-C13: after the loop')=0 THEN
  EXECUTE platform_private.friend_booking_bonus_replace_once(src,anchor,' END LOOP;'||extension||'END;');
 END IF;
 FOR s IN SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL ORDER BY runtime_schema LOOP
  PERFORM platform_private.install_booking_activity_exclusive_multi_recipient(s);
 END LOOP;
END;
$upgrade$;
