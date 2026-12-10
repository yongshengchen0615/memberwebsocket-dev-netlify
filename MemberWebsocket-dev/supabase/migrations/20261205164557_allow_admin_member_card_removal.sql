-- Allow an already authorized administrator to remove a member card even
-- when its holder has an independent administrator role in this merchant.
-- Keep the active-admin gate, exact confirmation, per-identity job lock,
-- member-only revocation and existing role-aware cleanup unchanged.
DO $admin_member_card_removal$
DECLARE
  v_schema text;
  v_begin text;
  v_finish text;
  v_old constant text := $old$if p_actor<>p_target and exists(select 1 from admins where line_user_id=p_target) then raise exception 'ADMIN_PROTECTED'; end if;$old$;
  v_marker constant text := '-- A member card and administrator authority are separate; this job only removes the member card.';
  v_cleanup constant text := '-- The administrator''s separate audit trail must remain intact.';
  v_count integer;
  v_template jsonb;
BEGIN
  FOR v_schema IN
    SELECT nspname FROM pg_namespace
    WHERE nspname='public' OR nspname ~ '^business_[0-9a-f]{32}$'
    ORDER BY nspname
  LOOP
    SELECT pg_get_functiondef(to_regprocedure(format('%I.begin_member_removal(text,text,text)',v_schema))),
           pg_get_functiondef(to_regprocedure(format('%I.finish_member_removal(text,uuid)',v_schema)))
      INTO v_begin,v_finish;
    IF v_begin IS NULL OR v_finish IS NULL OR strpos(v_finish,v_cleanup)=0 THEN
      RAISE EXCEPTION 'ADMIN_MEMBER_CARD_REMOVAL_CONTRACT_CHANGED: %',v_schema;
    END IF;
    v_count := (length(v_begin)-length(replace(v_begin,v_old,'')))/length(v_old);
    IF v_count=1 AND strpos(v_begin,v_marker)=0 THEN
      -- CREATE OR REPLACE retains schema binding, search_path and EXECUTE ACLs.
      EXECUTE replace(v_begin,v_old,v_marker);
    ELSIF v_count<>0 OR strpos(v_begin,v_marker)=0 THEN
      RAISE EXCEPTION 'ADMIN_MEMBER_CARD_REMOVAL_BEGIN_CHANGED: %',v_schema;
    END IF;
  END LOOP;

  SELECT snapshot INTO v_template
  FROM platform_private.business_templates WHERE version='business-v1-20261019'
  FOR UPDATE;
  SELECT count(*),min(f->>'definition') INTO v_count,v_finish
  FROM jsonb_array_elements(v_template->'functions') f
  WHERE f->>'name'='finish_member_removal';
  IF v_count<>1 OR strpos(v_finish,v_cleanup)=0 THEN
    RAISE EXCEPTION 'ADMIN_MEMBER_CARD_REMOVAL_TEMPLATE_FINISH_CHANGED';
  END IF;
  SELECT count(*),min(f->>'definition') INTO v_count,v_begin
  FROM jsonb_array_elements(v_template->'functions') f
  WHERE f->>'name'='begin_member_removal';
  IF v_count<>1 OR v_begin IS NULL THEN
    RAISE EXCEPTION 'ADMIN_MEMBER_CARD_REMOVAL_TEMPLATE_BEGIN_CHANGED';
  END IF;
  v_count := (length(v_begin)-length(replace(v_begin,v_old,'')))/length(v_old);
  IF v_count=1 AND strpos(v_begin,v_marker)=0 THEN
    UPDATE platform_private.business_templates
    SET snapshot=jsonb_set(v_template,'{functions}',(
      SELECT jsonb_agg(CASE WHEN f->>'name'='begin_member_removal'
        THEN jsonb_set(f,'{definition}',to_jsonb(replace(v_begin,v_old,v_marker)))
        ELSE f END ORDER BY ord)
      FROM jsonb_array_elements(v_template->'functions') WITH ORDINALITY AS funcs(f,ord)
    ))
    WHERE version='business-v1-20261019';
  ELSIF v_count<>0 OR strpos(v_begin,v_marker)=0 THEN
    RAISE EXCEPTION 'ADMIN_MEMBER_CARD_REMOVAL_TEMPLATE_BEGIN_CHANGED';
  END IF;
END
$admin_member_card_removal$;
