-- Only merchant-wide configuration. This route cannot read or alter any
-- member's missed appointments, existing restrictions or audit history.
CREATE FUNCTION public.platform_root_merchant_booking_no_show_policy(
 p_actor text,p_slug text,p_issued_at timestamptz,p_version integer DEFAULT NULL,p_policy jsonb DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE t platform_private.tenants; result jsonb; key text; raw jsonb; maximum integer;
 contact text; is_enabled boolean;
BEGIN
 t:=platform_private.require_root_merchant_settings_target(p_actor,p_slug,p_issued_at);
 IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 IF p_policy IS NOT NULL THEN
    IF p_version IS NULL OR p_version<1 OR jsonb_typeof(p_policy) IS DISTINCT FROM 'object'
      OR p_policy - ARRAY['enabled','thresholdCount','lookbackDays','durationCount','durationUnit','graceMinutes','contactText']<>'{}'::jsonb
      OR NOT p_policy ?& ARRAY['enabled','thresholdCount','lookbackDays','durationCount','durationUnit','graceMinutes','contactText']
      OR jsonb_typeof(p_policy->'enabled') IS DISTINCT FROM 'boolean'
      OR jsonb_typeof(p_policy->'contactText') IS DISTINCT FROM 'string'
      OR replace(replace(p_policy->>'contactText',chr(10),''),chr(13),'')~'[[:cntrl:]]'
    THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
    is_enabled:=(p_policy->>'enabled')::boolean;
    contact:=btrim(p_policy->>'contactText');
    IF char_length(contact)>500 OR (is_enabled AND contact='')
      OR (p_policy->'durationUnit'='null'::jsonb AND is_enabled)
      OR (p_policy->'durationUnit'<>'null'::jsonb AND (jsonb_typeof(p_policy->'durationUnit')<>'string'
        OR p_policy->>'durationUnit' NOT IN ('weeks','months')))
    THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
    FOREACH key IN ARRAY ARRAY['thresholdCount','lookbackDays','durationCount','graceMinutes'] LOOP
       raw:=p_policy->key;
       maximum:=CASE key WHEN 'thresholdCount' THEN 100 WHEN 'lookbackDays' THEN 3650 WHEN 'durationCount' THEN 120 ELSE 1440 END;
       IF raw='null'::jsonb THEN
          IF is_enabled THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
       ELSE
          IF jsonb_typeof(raw)<>'number' OR raw#>>'{}' !~ '^(0|[1-9][0-9]{0,3})$'
          THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
          IF (raw#>>'{}')::integer NOT BETWEEN (CASE key WHEN 'graceMinutes' THEN 0 ELSE 1 END) AND maximum
          THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
       END IF;
    END LOOP;
    EXECUTE format($save$UPDATE %I.booking_no_show_policy SET enabled=$1,threshold_count=($2->>'thresholdCount')::integer,
      lookback_days=($2->>'lookbackDays')::integer,duration_count=($2->>'durationCount')::integer,
      duration_unit=$2->>'durationUnit',grace_minutes=($2->>'graceMinutes')::integer,contact_text=$3,
      recording_since=CASE WHEN NOT enabled AND $1 THEN now() ELSE recording_since END,appeal_enabled=false,
      version=version+1,updated_at=clock_timestamp(),updated_by=$4
      WHERE id AND version=$5 RETURNING jsonb_build_object('business',$6,'version',version)
    $save$,t.runtime_schema) INTO result USING is_enabled,p_policy,contact,p_actor,p_version,t.slug;
    IF result IS NULL THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
    INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
      VALUES(p_actor,t.id,'ROOT_MERCHANT_NO_SHOW_POLICY_SAVED',jsonb_build_object('enabled',is_enabled,'version',result->'version'));
 ELSE
    EXECUTE format($read$SELECT jsonb_build_object('business',$1,'version',version,'policy',
      jsonb_build_object('enabled',enabled,'thresholdCount',threshold_count,'lookbackDays',lookback_days,
       'durationCount',duration_count,'durationUnit',duration_unit,'graceMinutes',grace_minutes,'contactText',contact_text))
      FROM %I.booking_no_show_policy WHERE id
    $read$,t.runtime_schema) INTO result USING t.slug;
    IF result IS NULL THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
 END IF;
 RETURN result;
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_merchant_booking_no_show_policy(text,text,timestamptz,integer,jsonb)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_merchant_booking_no_show_policy(text,text,timestamptz,integer,jsonb)
 TO service_role;
NOTIFY pgrst,'reload schema';
