-- Preserve each existing item’s category-derived restriction once. Categories
-- remain intact for sorting/rewards and are not a runtime policy after this.
do $booking_item_gender$
declare
  v_schema text;
  v_signature text;
  v_function text;
  v_definition text;
  v_anchor text;
  v_template jsonb;
  v_tables jsonb;
  v_functions jsonb;
  v_view_columns text;
  v_gender_patch text;
begin
  -- Serialize provisioning so the runtime list and the updated template form
  -- one rollout boundary. No booking row is backfilled or rewritten.
  lock table platform_private.tenants in exclusive mode;
  select snapshot into strict v_template from platform_private.business_templates
    where version='business-v1-20261019' for update;
  for v_schema in select 'public' union all
    select runtime_schema from platform_private.tenants where runtime_schema is not null
  loop
    if v_schema <> 'public' and v_schema !~ '^business_[0-9a-f]{32}$' then
      raise exception 'BOOKING_ITEM_GENDER_INVALID_SCHEMA';
    end if;
    execute format('alter table %I.booking_services add column female_requires_female_technician boolean',v_schema);
    execute format($backfill$
      update %1$I.booking_services s
      set female_requires_female_technician = s.id <> '00000000-0000-4000-8000-000000000010'::uuid
        and exists (select 1 from %1$I.booking_service_types t
          where lower(btrim(t.name))=lower(btrim(s.service_type)) and t.female_requires_female_technician)
      where s.female_requires_female_technician is null
    $backfill$,v_schema);
    execute format('alter table %I.booking_services alter column female_requires_female_technician set default false, alter column female_requires_female_technician set not null',v_schema);

    -- Replace only the policy lookup inside the trusted, row-locking guard.
    -- Preserve group create/update, friend, admin reassignment and onsite-null
    -- eligibility semantics. DELETE and completed history remain untouched.
    v_signature:=format('%I.validate_group_booking_eligibility(jsonb)',v_schema);
    v_definition:=pg_get_functiondef(v_signature::regprocedure);
    v_anchor:=format($anchor$SELECT coalesce(t.female_requires_female_technician,false)
            INTO v_female_rule FROM %1$I.booking_service_types t
              WHERE lower(btrim(t.name))=lower(btrim(v_service.service_type))
              LIMIT 1 FOR SHARE;$anchor$,v_schema);
    if length(v_definition)-length(replace(v_definition,v_anchor,''))<>length(v_anchor) then
      raise exception 'BOOKING_ITEM_GENDER_POLICY_CONTRACT_CHANGED: %',v_signature;
    end if;
    execute replace(v_definition,v_anchor,'v_female_rule := v_service.female_requires_female_technician;');

    -- The existing batch transaction and per-row version locks are retained.
    -- An explicit false overrides true; omitted field retains the current row.
    v_signature:=format('%I.apply_booking_service_batch(jsonb,text)',v_schema);
    v_definition:=pg_get_functiondef(v_signature::regprocedure);
    if position('v_requires_companion boolean' in v_definition)=0
        or position('  if char_length(v_title)' in v_definition)=0
        or position('is_active, requires_companion_service, created_by' in v_definition)=0
        or position('v_active, coalesce(v_requires_companion,false), p_actor' in v_definition)=0
        or position('requires_companion_service=coalesce(v_requires_companion,v_current_requires_companion)' in v_definition)=0 then
      raise exception 'BOOKING_ITEM_GENDER_BATCH_CONTRACT_CHANGED: %',v_signature;
    end if;
    v_definition:=replace(v_definition,'v_requires_companion boolean','v_female_rule boolean; v_requires_companion boolean');
    v_definition:=replace(v_definition,'    if char_length(v_title)',$batch$
    v_female_rule:=null;
    if v_op ? 'femaleRequiresFemaleTechnician' then
      if jsonb_typeof(v_op->'femaleRequiresFemaleTechnician')<>'boolean' then raise exception 'INVALID_SERVICE_GENDER_RULE'; end if;
      v_female_rule:=(v_op->>'femaleRequiresFemaleTechnician')::boolean;
    end if;
    if char_length(v_title)$batch$);
    v_definition:=replace(v_definition,'is_active, requires_companion_service, created_by',
      'is_active, requires_companion_service, female_requires_female_technician, created_by');
    v_definition:=replace(v_definition,'v_active, coalesce(v_requires_companion,false), p_actor',
      'v_active, coalesce(v_requires_companion,false), coalesce(v_female_rule,false), p_actor');
    v_definition:=replace(v_definition,'requires_companion_service=coalesce(v_requires_companion,v_current_requires_companion)',
      'requires_companion_service=coalesce(v_requires_companion,v_current_requires_companion), female_requires_female_technician=coalesce(v_female_rule,female_requires_female_technician)');
    execute v_definition;

    -- Persist the recorded salutation for new confirmed and frontdesk phone
    -- reservations. A phone booking starts unassigned, which is still allowed.
    foreach v_function in array array['admin_create_phone_booking_request','frontdesk_create_phone_booking_request']
    loop
      v_signature:=format('%I.%I(text,text,date,time without time zone,text,text,text,jsonb,text)',v_schema,v_function);
      if v_schema='public' and v_function='frontdesk_create_phone_booking_request' then continue; end if;
      v_definition:=pg_get_functiondef(v_signature::regprocedure);
      v_anchor:='(booking_id,position,technician_id)'||E'\n  '||'values(v_booking.id,1,null)';
      if length(v_definition)-length(replace(v_definition,v_anchor,''))<>length(v_anchor) then
        raise exception 'BOOKING_ITEM_GENDER_PHONE_CONTRACT_CHANGED: %',v_signature;
      end if;
      execute replace(v_definition,v_anchor,
        '(booking_id,position,technician_id,gender)'||E'\n  '||'values(v_booking.id,1,null,case v_salutation when ''mr'' then ''male'' when ''ms'' then ''female'' end)');
    end loop;

    -- For an old phone booking whose original participant had no gender, use
    -- its persisted contact salutation during future reassignment, not the
    -- opening browser's input. No changes to the original booking/history.
    v_signature:=format('%I.validate_stored_booking_eligibility(uuid,jsonb)',v_schema);
    v_definition:=pg_get_functiondef(v_signature::regprocedure);
    v_anchor:='coalesce(v_person.gender,'''')';
    v_gender_patch:=format($patch$coalesce(v_person.gender,
      (select case b.contact_salutation when 'mr' then 'male' when 'ms' then 'female' end
         from %I.bookings b where b.id=p_booking_id and b.member_id is null and v_person.position=1),'')$patch$,v_schema);
    if length(v_definition)-length(replace(v_definition,v_anchor,''))<>length(v_anchor) then
      raise exception 'BOOKING_ITEM_GENDER_STORED_CONTRACT_CHANGED: %',v_signature;
    end if;
    execute replace(v_definition,v_anchor,v_gender_patch);

    -- Preview price projections preserve column order. Append the new boolean
    -- at the end rather than rebuilding the original view with star expansion.
    if to_regclass(format('%I.booking_services_priced',v_schema)) is not null then
      select string_agg(case attname
        when 'price_amount' then '(p.price->>''priceAmount'')::integer as price_amount'
        when 'price_version' then 'p.price->>''priceVersion'' as price_version'
        when 'next_price_at' then 'p.price->>''nextPriceAt'' as next_price_at'
        else 'bs.'||quote_ident(attname) end, ',' order by attnum)
      into v_view_columns from pg_attribute where attrelid=to_regclass(format('%I.booking_services_priced',v_schema))
        and attnum>0 and not attisdropped;
      execute format($view$create or replace view %1$I.booking_services_priced with(security_invoker=true)
        as select %2$s,bs.female_requires_female_technician
        from %1$I.booking_services bs cross join lateral(select %1$I.booking_price_resolve(bs.id) price offset 0)p$view$,v_schema,v_view_columns);
    end if;
  end loop;

  select jsonb_agg(case when t->>'name'='booking_services'
    then jsonb_set(t,'{columns}',t->'columns'||jsonb_build_array(jsonb_build_object(
      'name','female_requires_female_technician','type','boolean','default','false',
      'notNull',true,'identity','','generated','')))
    else t end order by ord)
    into v_tables from jsonb_array_elements(v_template->'tables') with ordinality item(t,ord);
  select jsonb_agg(case when f->>'name' in ('validate_group_booking_eligibility','validate_stored_booking_eligibility',
      'admin_create_phone_booking_request','apply_booking_service_batch')
    then jsonb_set(f,'{definition}',to_jsonb(pg_get_functiondef((
      select p.oid from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public' and p.proname=f->>'name' limit 1))))
    else f end order by ord)
    into v_functions from jsonb_array_elements(v_template->'functions') with ordinality item(f,ord);
  update platform_private.business_templates
    set snapshot=jsonb_set(jsonb_set(v_template,'{tables}',v_tables),'{functions}',v_functions)
    where version='business-v1-20261019';
end $booking_item_gender$;
notify pgrst,'reload schema';
