-- Repair only the retired default general label, including writers cloned after 20261128155000.
-- Expected public writer is already the canonical one from the bronze migration.
DO $bronze$
DECLARE
  canonical text := pg_catalog.pg_get_functiondef('public.save_tier_settings(text,jsonb)'::regprocedure);
  old_clause CONSTANT text := $old$when 'general' then '一般會員'$old$;
  new_clause CONSTANT text := $new$when 'general' then '銅級會員'$new$;
  template_version CONSTANT text := 'business-v1-20261019';
  tpl jsonb;
  needs_rename boolean;
  idx text;
  writer text;
  item record;
BEGIN
  IF strpos(canonical,new_clause) = 0 OR strpos(canonical,old_clause) <> 0 THEN
    RAISE EXCEPTION 'BRONZE_REFERENCE_MISMATCH';
  END IF;
  SELECT snapshot INTO STRICT tpl FROM platform_private.business_templates
   WHERE version=template_version FOR UPDATE;
  SELECT (f.ord-1)::text, f.obj->>'definition' INTO STRICT idx,writer
    FROM jsonb_array_elements(tpl->'functions') WITH ORDINALITY f(obj,ord)
   WHERE f.obj->>'name'='save_tier_settings'
     AND f.obj->>'identityArgs'='p_actor_line_user_id text, p_settings jsonb';
  IF replace(writer,old_clause,new_clause) IS DISTINCT FROM canonical THEN
    RAISE EXCEPTION 'BRONZE_TEMPLATE_MISMATCH';
  END IF;
  IF writer <> canonical THEN
    UPDATE platform_private.business_templates
       SET snapshot=jsonb_set(tpl,ARRAY['functions',idx,'definition'],to_jsonb(canonical),false)
     WHERE version=template_version;
  END IF;
  FOR item IN
    SELECT nspname AS sch FROM pg_catalog.pg_namespace
     WHERE nspname ~ '^business_[0-9a-f]{32}$'
       AND to_regclass(format('%I.membership_tier_settings',nspname)) IS NOT NULL
     ORDER BY nspname
  LOOP
    writer := pg_catalog.pg_get_functiondef(to_regprocedure(format('%I.save_tier_settings(text,jsonb)',item.sch)));
    IF replace(writer,old_clause,new_clause) IS DISTINCT FROM
         regexp_replace(canonical,E'\\mpublic\\M',item.sch,'g') THEN
      RAISE EXCEPTION 'BRONZE_TENANT_WRITER_MISMATCH';
    END IF;
    IF strpos(writer,old_clause)>0 THEN
      EXECUTE replace(writer,old_clause,new_clause);
    END IF;
    EXECUTE format('SELECT EXISTS(SELECT 1 FROM %I.membership_tier_settings WHERE tier_key=$1 AND tier_label=$2)',item.sch)
      INTO STRICT needs_rename USING 'general','一般會員';
    IF needs_rename THEN
      EXECUTE format('UPDATE %I.membership_tier_settings SET tier_label=$1 WHERE tier_key=$2 AND tier_label=$3',item.sch)
        USING '銅級會員','general','一般會員';
    END IF;
  END LOOP;
END
$bronze$;
