-- #455: keep the existing AFTER INSERT statement trigger and per-tenant
-- created_at index. One wall-clock boundary per invocation makes the DELETE
-- indexable without using transaction start time or assuming seven 24h days.
DO $retention$
DECLARE
  blueprint jsonb; pos int; definition text; shop record;
  previous constant text := $ddl$CREATE OR REPLACE FUNCTION public.prune_realtime_events()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
  delete from public.realtime_events
  where created_at < clock_timestamp() - interval '7 days';
  return null;
end;
$function$
$ddl$;
  revised constant text := replace(previous,
    $old$begin
  delete from public.realtime_events
  where created_at < clock_timestamp() - interval '7 days';$old$,
    $new$declare retention_cutoff constant timestamptz := clock_timestamp() - interval '7 days';
begin
  delete from public.realtime_events
  where created_at < retention_cutoff;$new$);
BEGIN
  -- The provisioner takes this key before reading the template. Use its
  -- existing fence, not an exclusive registry lock or any booking lock.
  IF current_setting('transaction_isolation') <> 'read committed'
     OR strpos(pg_get_functiondef('public.platform_provision_business_base_20261021(uuid)'::regprocedure),
               'pg_advisory_xact_lock(hashtextextended(''platform:business-provision'',0))')=0 THEN
    RAISE EXCEPTION 'RETENTION_PROVISION_CONTRACT_CHANGED';
  END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('platform:business-provision',0)) THEN
    RAISE EXCEPTION 'RETENTION_PROVISION_BUSY' USING ERRCODE='55P03';
  END IF;

  -- Fail the transaction immediately during maintenance or shop removal.
  -- Ordinary bookings already use FOR SHARE and can continue to commit.
  LOCK TABLE platform_private.tenants IN ROW SHARE MODE NOWAIT;
  LOCK TABLE platform_private.business_templates IN EXCLUSIVE MODE NOWAIT;
  SELECT snapshot INTO STRICT blueprint FROM platform_private.business_templates
    WHERE version='business-v1-20261019' FOR UPDATE NOWAIT;
  SELECT (ordinality-1)::int, item->>'definition' INTO STRICT pos,definition
    FROM jsonb_array_elements(blueprint->'functions') WITH ORDINALITY AS f(item,ordinality)
    WHERE item->>'name'='prune_realtime_events' AND item->>'identityArgs'='';
  IF definition IS DISTINCT FROM previous OR previous=revised THEN
    RAISE EXCEPTION 'RETENTION_BLUEPRINT_DRIFT';
  END IF;
  FOR shop IN SELECT id,runtime_schema AS s FROM platform_private.tenants
    WHERE runtime_schema IS NOT NULL ORDER BY id FOR SHARE NOWAIT
  LOOP
    IF shop.s IS DISTINCT FROM 'business_'||replace(shop.id::text,'-','')
       OR pg_get_functiondef(to_regprocedure(format('%I.prune_realtime_events()',shop.s)))
          IS DISTINCT FROM platform_private.business_sql(previous,shop.s) THEN
      RAISE EXCEPTION 'RETENTION_TENANT_DRIFT';
    END IF;
    EXECUTE platform_private.business_sql(revised,shop.s);
  END LOOP;
  UPDATE platform_private.business_templates
    SET snapshot=jsonb_set(blueprint,ARRAY['functions',pos::text,'definition'],to_jsonb(revised))
    WHERE version='business-v1-20261019';
END;
$retention$;
