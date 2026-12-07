-- Root membership policy editor: production-scope terms only, never a list of
-- members, consents, or synthetic test-account terms. Tenant schemas come
-- exclusively from the locked, verified server-side merchant row.
CREATE FUNCTION public.platform_root_merchant_membership_terms(
 p_actor text,p_slug text,p_issued_at timestamptz,p_command text,p_input jsonb DEFAULT '{}'::jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE t platform_private.tenants; payload jsonb; v jsonb; before_row jsonb; prior platform_private.requests;
 root_request_id uuid; requested_id uuid; current_id uuid; h text; expected timestamptz;
BEGIN
 IF p_command IS NULL OR p_command NOT IN ('list','draft.save','activate')
 OR jsonb_typeof(p_input) IS DISTINCT FROM 'object'
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 t:=platform_private.require_root_merchant_settings_target(p_actor,p_slug,p_issued_at);
 IF t.features->'membership' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 IF p_command='list' THEN
  EXECUTE format($sql$
   SELECT coalesce(jsonb_agg(to_jsonb(items) ORDER BY
     CASE items.status WHEN 'active' THEN 0 WHEN 'draft' THEN 1 ELSE 2 END,items."updatedAt" DESC,items.id),'[]'::jsonb)
   FROM (
    SELECT id,version,title,summary,body,status,required,effective_at "effectiveAt",
      reconsent_existing "reconsentExisting",updated_at "updatedAt"
    FROM %I.membership_terms WHERE scope='production'
    ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'draft' THEN 1 ELSE 2 END,updated_at DESC,id LIMIT 50
   ) items
  $sql$,t.runtime_schema) INTO v;
  RETURN jsonb_build_object('business',t.slug,'terms',v);
 END IF;
 root_request_id:=(p_input->>'requestId')::uuid;
 requested_id:=(p_input->>'id')::uuid;
 expected:=(p_input->>'expectedUpdatedAt')::timestamptz;
 IF root_request_id IS NULL OR coalesce(p_input->>'payloadHash','') !~ '^[a-f0-9]{64}$'
  OR (requested_id IS NOT NULL AND expected IS NULL) OR (p_command='activate' AND requested_id IS NULL)
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(root_request_id::text,0));
 h:=encode(sha256(convert_to(t.id::text||':'||p_command||':'||(p_input->>'payloadHash'),'UTF8')), 'hex');
 SELECT * INTO prior FROM platform_private.requests r WHERE r.request_id=root_request_id;
 IF FOUND THEN
   IF prior.actor IS DISTINCT FROM p_actor OR prior.operation IS DISTINCT FROM 'root_merchant_membership_terms'
    OR prior.payload_hash IS DISTINCT FROM h THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
   RETURN prior.result;
 END IF;
 IF p_command='activate' THEN EXECUTE format('lock table %I.membership_terms in share row exclusive mode',t.runtime_schema); END IF;
 IF requested_id IS NOT NULL THEN
  EXECUTE format('select jsonb_build_object(''updatedAt'',updated_at,''required'',required,''effectiveAt'',effective_at) from %I.membership_terms
    where id=$1 and scope=''production'' and status=''draft'' for update',t.runtime_schema)
   INTO before_row USING requested_id;
  IF before_row IS NULL THEN RAISE EXCEPTION 'TERMS_IMMUTABLE'; END IF;
  IF (before_row->>'updatedAt')::timestamptz IS DISTINCT FROM expected THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 END IF;
 IF p_command='draft.save' THEN
  payload:=p_input->'terms';
  IF jsonb_typeof(payload) IS DISTINCT FROM 'object'
   OR payload-ARRAY['version','title','summary','body','required','effectiveAt','reconsentExisting']<>'{}'::jsonb
   OR char_length(btrim(coalesce(payload->>'version',''))) NOT BETWEEN 1 AND 40
   OR char_length(btrim(coalesce(payload->>'title',''))) NOT BETWEEN 1 AND 120
   OR char_length(btrim(coalesce(payload->>'body',''))) NOT BETWEEN 1 AND 20000
   OR char_length(coalesce(payload->>'summary',''))>500
   OR jsonb_typeof(payload->'required') IS DISTINCT FROM 'boolean'
   OR jsonb_typeof(payload->'reconsentExisting') IS DISTINCT FROM 'boolean'
   OR payload->>'effectiveAt' IS NULL OR NOT isfinite((payload->>'effectiveAt')::timestamptz)
  THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  IF requested_id IS NULL THEN
   EXECUTE format($sql$
    INSERT INTO %I.membership_terms(scope,version,title,summary,body,required,effective_at,reconsent_existing,created_by,updated_by)
    VALUES('production',btrim($1->>'version'),btrim($1->>'title'),coalesce($1->>'summary',''),$1->>'body',
     ($1->>'required')::boolean,($1->>'effectiveAt')::timestamptz,($1->>'reconsentExisting')::boolean,$2,$2) RETURNING id
   $sql$,t.runtime_schema) INTO current_id USING payload,p_actor;
  ELSE
   EXECUTE format($sql$
    UPDATE %I.membership_terms SET version=btrim($1->>'version'),title=btrim($1->>'title'),
     summary=coalesce($1->>'summary',''),body=$1->>'body',required=($1->>'required')::boolean,
     effective_at=($1->>'effectiveAt')::timestamptz,reconsent_existing=($1->>'reconsentExisting')::boolean,
     updated_by=$2,updated_at=clock_timestamp()
    WHERE id=$3 AND scope='production' AND status='draft' RETURNING id
   $sql$,t.runtime_schema) INTO current_id USING payload,p_actor,requested_id;
  END IF;
 ELSE
  IF (before_row->>'required')::boolean IS DISTINCT FROM TRUE OR (before_row->>'effectiveAt')::timestamptz>clock_timestamp()
  THEN RAISE EXCEPTION 'TERMS_NOT_EFFECTIVE'; END IF;
  EXECUTE format('update %I.membership_terms set status=''archived'',updated_by=$1,updated_at=clock_timestamp()
   where scope=''production'' and status=''active''',t.runtime_schema) USING p_actor;
  EXECUTE format('update %I.membership_terms set status=''active'',activated_at=clock_timestamp(),updated_by=$1,updated_at=clock_timestamp()
   where id=$2 and scope=''production'' and status=''draft'' returning id',t.runtime_schema) INTO current_id USING p_actor,requested_id;
 END IF;
 IF current_id IS NULL THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 v:=jsonb_build_object('business',t.slug,'id',current_id,'command',p_command);
 INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
  VALUES(p_actor,t.id,'ROOT_MERCHANT_MEMBERSHIP_TERMS_UPDATED',v-'business');
 INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result)
  VALUES(root_request_id,p_actor,'root_merchant_membership_terms',h,v);
 RETURN v;
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_merchant_membership_terms(text,text,timestamptz,text,jsonb)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_merchant_membership_terms(text,text,timestamptz,text,jsonb) TO service_role;
NOTIFY pgrst,'reload schema';
