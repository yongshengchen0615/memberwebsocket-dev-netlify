-- Keep the existing transfer ledger, identity, replay, friendship and claim
-- locks. A campaign default of true preserves existing coupon/lottery grants.
-- Fail the release on installer drift instead of leaving one schema unguarded.
DO $policy$
DECLARE
  tpl jsonb; idx text; cols jsonb; s text; src text; change record;
  masked constant text := $old$left(o.display_name,1)||'○'$old$;
  friend_name constant text := $new$case when r.status='accepted' and o.is_test_account=m.is_test_account
      then coalesce(nullif(btrim(o.display_name),''),'好友') else left(o.display_name,1)||'○' end$new$;
  restricted constant text := 'if v_ticket.fixed_ticket_template_id is not null';
  check_policy constant text := $new$if v_ticket.allow_transfer is not true then
    raise exception 'EVENT_TICKET_TRANSFER_DISABLED';
  end if;
  if v_ticket.fixed_ticket_template_id is not null$new$;
BEGIN
  SELECT snapshot INTO STRICT tpl FROM platform_private.business_templates
    WHERE version='business-v1-20261019' FOR UPDATE;
  SELECT (ord-1)::text,obj->'columns' INTO STRICT idx,cols
    FROM jsonb_array_elements(tpl->'tables') WITH ORDINALITY t(obj,ord)
    WHERE obj->>'name'='event_tickets';
  IF cols IS NULL OR cols @> '[{"name":"allow_transfer"}]' THEN RAISE EXCEPTION 'GIFT_TEMPLATE_CHANGED'; END IF;
  tpl:=jsonb_set(tpl,ARRAY['tables',idx,'columns'],cols||
    '[{"name":"allow_transfer","type":"boolean","default":"true","notNull":true,"identity":"","generated":""}]'::jsonb);

  FOR change IN SELECT * FROM (VALUES
      ('member_friend_action','text,text,text',masked,friend_name),
      ('transfer_event_ticket_to_friend','text,text,text,text',restricted,check_policy)
    ) AS v(fn,args,marker,replacement)
  LOOP
    SELECT (ord-1)::text,obj->>'definition' INTO STRICT idx,src
      FROM jsonb_array_elements(tpl->'functions') WITH ORDINALITY f(obj,ord)
      WHERE obj->>'name'=change.fn;
    IF src IS NULL OR length(src)-length(replace(src,change.marker,''))<>length(change.marker)
      THEN RAISE EXCEPTION 'GIFT_TEMPLATE_CHANGED: %',change.fn; END IF;
    tpl:=jsonb_set(tpl,ARRAY['functions',idx,'definition'],to_jsonb(replace(src,change.marker,change.replacement)));
  END LOOP;
  UPDATE platform_private.business_templates SET snapshot=tpl WHERE version='business-v1-20261019';

  FOR s IN SELECT 'public' UNION ALL SELECT runtime_schema FROM platform_private.tenants
    WHERE runtime_schema='business_'||replace(id::text,'-','') ORDER BY 1
  LOOP
    EXECUTE format('ALTER TABLE %I.event_tickets ADD COLUMN allow_transfer boolean NOT NULL DEFAULT true',s);
    FOR change IN SELECT * FROM (VALUES
        ('member_friend_action','text,text,text',masked,friend_name),
        ('transfer_event_ticket_to_friend','text,text,text,text',restricted,check_policy)
      ) AS v(fn,args,marker,replacement)
    LOOP
      src:=pg_get_functiondef(format('%I.%I(%s)',s,change.fn,change.args)::regprocedure);
      IF length(src)-length(replace(src,change.marker,''))<>length(change.marker)
        THEN RAISE EXCEPTION 'GIFT_FUNCTION_CHANGED: %.%',s,change.fn; END IF;
      EXECUTE replace(src,change.marker,change.replacement);
    END LOOP;
  END LOOP;
END $policy$;

-- Keep the same private source RPC and the original grant/notification
-- path. A past referral alone never authorizes a current full name.
DO $sources$
DECLARE
  s text; src text; label text;
  old_label constant text := $old$CASE WHEN nullif(btrim(b.display_name),'') IS NULL THEN '好友' ELSE left(btrim(b.display_name),1)||'○' END
      ||'（'||b.member_code||'）'$old$;
  new_label constant text := $new$CASE WHEN b.status='active' AND b.membership_status='active' AND EXISTS (
        SELECT 1 FROM %1$I.member_friendships f JOIN %1$I.members a ON a.id=p_member_id
        WHERE f.member_a=least(p_member_id,b.id) AND f.member_b=greatest(p_member_id,b.id)
          AND f.status='accepted' AND a.is_test_account=b.is_test_account)
        THEN coalesce(nullif(btrim(b.display_name),''),'好友') ELSE '好友' END$new$;
BEGIN
  FOR s IN SELECT NULL::text UNION ALL SELECT runtime_schema FROM platform_private.tenants
    WHERE runtime_schema='business_'||replace(id::text,'-','')
  LOOP
    IF s IS NULL THEN
      src:=pg_get_functiondef('platform_private.install_member_friend_accept_rewards(text)'::regprocedure);
      label:=new_label;
    ELSE
      src:=pg_get_functiondef(format('%I.member_friend_referral_coupon_sources(uuid)',s)::regprocedure);
      label:=format(new_label,s);
    END IF;
    IF length(src)-length(replace(src,old_label,''))<>length(old_label)
      THEN RAISE EXCEPTION 'FRIEND_SOURCE_CHANGED: %',s; END IF;
    EXECUTE replace(src,old_label,label);
  END LOOP;
END $sources$;

-- Extend the existing root definition, versioned save, activation draft and
-- both copy paths. Legacy clients omitting allowTransfer keep the saved value.
DO $ticket_editor$
DECLARE
  change record; src text;
  editor constant regprocedure:='public.platform_root_merchant_event_tickets(text,text,timestamptz,text,timestamptz,uuid,text,jsonb)';
BEGIN
  FOR change IN SELECT * FROM (VALUES
    ('platform_private.normalize_root_ticket_definition(jsonb,boolean)'::regprocedure,
      $a$'redemptionLocations','prizes']<>'{}'::jsonb$a$,
      $b$'redemptionLocations','prizes','allowTransfer']<>'{}'::jsonb
    OR (data ? 'allowTransfer' AND (p_event IS NOT TRUE OR jsonb_typeof(data->'allowTransfer') IS DISTINCT FROM 'boolean'))$b$,1),
    (editor,$a$'prizes',e.prizes,'requiresLocation'$a$,$b$'prizes',e.prizes,'allowTransfer',e.allow_transfer,'requiresLocation'$b$,1),
    (editor,'prizes,status,requires_location','prizes,status,allow_transfer,requires_location',1),
    (editor,$a$$1->>'status',($1->>'requiresLocation')$a$,
      $b$$1->>'status',coalesce(($1->>'allowTransfer')::boolean,true),($1->>'requiresLocation')$b$,1),
    (editor,$a$requires_location=($1->>'requiresLocation')$a$,
      $b$allow_transfer=coalesce(($1->>'allowTransfer')::boolean,allow_transfer),
      requires_location=($1->>'requiresLocation')$b$,1)
    ) AS v(fn,marker,replacement,occurrences)
  LOOP
    src:=pg_get_functiondef(change.fn);
    IF length(src)-length(replace(src,change.marker,''))<>length(change.marker)*change.occurrences
      THEN RAISE EXCEPTION 'GIFT_SETTINGS_CHANGED: % %',change.fn,change.marker; END IF;
    EXECUTE replace(src,change.marker,change.replacement);
  END LOOP;
END $ticket_editor$;

DO $settings$
DECLARE
  change record; src text;
  draft constant regprocedure:='platform_private.root_closed_new_event_ticket(platform_private.tenants,jsonb,text,jsonb)';
BEGIN
  FOR change IN SELECT * FROM (VALUES
    ('public.platform_root_native_admin_offers(text,text,text,jsonb)'::regprocedure,
      'quota,requires_location,redemption_locations','quota,allow_transfer,requires_location,redemption_locations',1),
    ('platform_private.root_closed_event_ticket_settings(text,text)'::regprocedure,
      'quota,requires_location,redemption_locations','quota,allow_transfer,requires_location,redemption_locations',1),
    (draft,$a$definition:=p_input->'offer';r:=definition->'rules';$a$,
      $b$definition:=p_input->'offer';r:=definition->'rules';
  IF NOT (definition->'definition' ? 'allowTransfer') THEN
    definition:=jsonb_set(definition,'{definition,allowTransfer}',coalesce(previous->'allow_transfer','true'::jsonb));
  END IF;$b$,1),
    (draft,$a$'quota',v->'quota','requires_location'$a$,$b$'quota',v->'quota','allow_transfer',n->'allowTransfer','requires_location'$b$,1),
    ('public.platform_root_native_offer_copy(text,text,text,text,text,uuid,text)'::regprocedure,
      'quota,requires_location,redemption_locations','quota,allow_transfer,requires_location,redemption_locations',2),
    ('public.platform_root_native_offer_draft_copy(text,text,text,text,text,timestamptz,uuid,text)'::regprocedure,
      $a$'requiresLocation',s->'requires_location'$a$,
      $b$'allowTransfer',coalesce(s->'allow_transfer','true'::jsonb),'requiresLocation',s->'requires_location'$b$,1)
    ) AS v(fn,marker,replacement,occurrences)
  LOOP
    src:=pg_get_functiondef(change.fn);
    IF length(src)-length(replace(src,change.marker,''))<>length(change.marker)*change.occurrences
      THEN RAISE EXCEPTION 'GIFT_SETTINGS_CHANGED: % %',change.fn,change.marker; END IF;
    EXECUTE replace(src,change.marker,change.replacement);
  END LOOP;
END $settings$;
NOTIFY pgrst,'reload schema';
