-- #429. Both existing service-only entry points retain their actor, grant,
-- tenant and session checks. Change only the private members read path.
DO $picker$
DECLARE
 d text:=pg_get_functiondef('platform_private.admin_member_booking(platform_private.tenants,text,jsonb,boolean)'::regprocedure);
BEGIN
 d:=platform_private.booking_roster_replace_once(d,
 $old$IF coalesce(length(q),0) NOT BETWEEN 1 AND 50$old$,
 $new$IF input ? 'page' THEN
   IF input->'page' IS DISTINCT FROM 'true'::jsonb
      OR input-ARRAY['operation','page','after']<>'{}'::jsonb
      OR (input ? 'after' AND (jsonb_typeof(input->'after')<>'string'
          OR btrim(input->>'after')='' OR length(input->>'after')>4096))
   THEN RAISE EXCEPTION 'INVALID_PROXY_BOOKING'; END IF;
   -- The shop's unique, non-null member_code is the keyset, not an offset.
   -- Peek one row ahead. No per-member tier, date or roster calculation here.
   EXECUTE format($page$
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'memberId',id,'memberCode',member_code,'displayName',display_name
    ) ORDER BY member_code),'[]'::jsonb) FROM (
     SELECT m.id,m.member_code,m.display_name FROM %1$I.members m
      WHERE ($1 IS NULL OR m.member_code>$1) AND btrim(m.member_code)<>''
        AND m.status='active' AND m.membership_status='active' AND m.is_test_account IS NOT TRUE
        AND m.salutation IN ('mr','ms')
        AND %1$I.has_current_membership_terms_consent(m.id)
        AND %1$I.booking_active_restriction(m.id,statement_timestamp()) IS NULL
      ORDER BY m.member_code LIMIT 21
    ) candidates
   $page$,s) INTO result USING input->>'after';
   IF jsonb_array_length(result)>20 THEN
    RETURN jsonb_build_object('members',result-20,'nextCursor',result->19->>'memberCode');
   END IF;
   RETURN jsonb_build_object('members',result,'nextCursor',null);
  ELSIF input ? 'memberId' THEN
   IF input-ARRAY['operation','memberId']<>'{}'::jsonb
      OR jsonb_typeof(input->'memberId')<>'string'
      OR (input->>'memberId') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
   THEN RAISE EXCEPTION 'INVALID_PROXY_BOOKING'; END IF;
   mid:=(input->>'memberId')::uuid;
  ELSIF coalesce(length(q),0) NOT BETWEEN 1 AND 50$new$);

 -- An exact choice reuses the current eligibility and booking constraints.
 -- Cached clients can still use their original bounded nonempty text search.
 d:=platform_private.booking_roster_replace_once(d,
 $old$AND (strpos(lower(m.member_code),lower($1))>0 OR strpos(lower(m.display_name),lower($1))>0)$old$,
 $new$AND CASE WHEN $2 IS NOT NULL THEN m.id=$2 AND btrim(m.member_code)<>''
                ELSE strpos(lower(m.member_code),lower($1))>0 OR strpos(lower(m.display_name),lower($1))>0 END$new$);
 d:=platform_private.booking_roster_replace_once(d,
 $old$$search$,s) INTO result USING q;$old$,
 $new$$search$,s) INTO result USING q,mid;
  IF mid IS NOT NULL AND jsonb_array_length(result->'members')<>1
  THEN RAISE EXCEPTION 'PROXY_MEMBER_UNAVAILABLE'; END IF;$new$);
 EXECUTE d;
END $picker$;
