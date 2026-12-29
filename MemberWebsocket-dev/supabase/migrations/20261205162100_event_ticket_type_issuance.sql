-- Trusted tenant policy, serialized against root entitlement updates. Coupon
-- is deliberately not switchable. Non-tenant legacy schemas are not migrated.
CREATE FUNCTION platform_private.activity_ticket_type_enabled(p_schema text,p_kind text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE policy jsonb;
BEGIN
 IF p_kind='coupon' THEN RETURN true; END IF;
 IF p_kind IS NULL OR p_kind NOT IN ('lottery','referral','membership_join','fixed','birthday') THEN RETURN false; END IF;
 SELECT t.entitlements INTO policy FROM platform_private.tenants t WHERE t.runtime_schema=p_schema FOR SHARE;
 RETURN FOUND AND NOT coalesce(policy->'disabledEventTicketTypes' ? p_kind,false);
END $$;
REVOKE ALL ON FUNCTION platform_private.activity_ticket_type_enabled(text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION platform_private.activity_ticket_type_enabled(text,text) TO service_role;

CREATE FUNCTION platform_private.guard_activity_ticket_definition()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE kind text;
BEGIN
 IF TG_TABLE_NAME='fixed_ticket_templates' THEN
  kind:=CASE WHEN NEW.schedule_type='birthday_month' THEN 'birthday' ELSE 'fixed' END;
  IF TG_OP='UPDATE' AND NEW.schedule_type IS NOT DISTINCT FROM OLD.schedule_type
   AND NOT(NEW.status='active' AND (OLD.status IS DISTINCT FROM 'active' OR (OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL)))
  THEN RETURN NEW; END IF;
 ELSE
  -- Fixed outputs themselves are always coupon rows. The scheduler checks the
  -- template's applicable kind before generating them.
  kind:=NEW.ticket_type;
  IF TG_OP='UPDATE' AND NEW.ticket_type IS NOT DISTINCT FROM OLD.ticket_type
   AND NOT(NEW.status='active' AND (OLD.status IS DISTINCT FROM 'active' OR (OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL)))
  THEN RETURN NEW; END IF;
 END IF;
 IF NOT platform_private.activity_ticket_type_enabled(TG_TABLE_SCHEMA,kind) THEN
  RAISE EXCEPTION 'EVENT_TICKET_TYPE_DISABLED';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION platform_private.guard_activity_ticket_definition() FROM PUBLIC,anon,authenticated,service_role;

-- Last line of defense for canonical direct issuance, without affecting claim
-- updates (use, gift transfer, expiry) or locking tenant policy for ordinary coupons.
CREATE FUNCTION platform_private.guard_activity_ticket_claim_issue()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE campaign_kind text; schedule_kind text; template uuid;
BEGIN
 EXECUTE format('select ticket_type,fixed_ticket_template_id from %I.event_tickets where id=$1',TG_TABLE_SCHEMA)
   INTO campaign_kind,template USING NEW.event_ticket_id;
 -- Missing campaigns still fail at the existing foreign key.
 IF campaign_kind IS NULL THEN RETURN NEW; END IF;
 IF template IS NOT NULL THEN
  EXECUTE format('select schedule_type from %I.fixed_ticket_templates where id=$1',TG_TABLE_SCHEMA)
    INTO schedule_kind USING template;
  campaign_kind:=CASE WHEN schedule_kind='birthday_month' THEN 'birthday' ELSE 'fixed' END;
 END IF;
 IF NOT platform_private.activity_ticket_type_enabled(TG_TABLE_SCHEMA,campaign_kind) THEN
  RAISE EXCEPTION 'EVENT_TICKET_TYPE_DISABLED';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION platform_private.guard_activity_ticket_claim_issue() FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.install_activity_ticket_type_policy(s text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE spec record; src text; fragment text; guard text; item text;
BEGIN
 IF s IS NULL OR s !~ '^business_[a-f0-9]{32}$' OR
   NOT EXISTS(SELECT FROM platform_private.tenants WHERE runtime_schema=s)
 THEN RAISE EXCEPTION 'EVENT_TICKET_POLICY_INVALID_SCHEMA'; END IF;
 FOR spec IN SELECT * FROM (VALUES
  ('issue_eligible_general_event_ticket(uuid)', 'with issued as (',
   'if not platform_private.activity_ticket_type_enabled(%L,v_event.ticket_type) then return 0; end if;'),
  ('issue_member_tier_event_tickets(uuid)', '    -- Also serializes with the campaign-activation issuer and gift transfer RPCs.',
   'if not platform_private.activity_ticket_type_enabled(%L,v_event.ticket_type) then continue; end if;'),
  ('issue_membership_join_ticket(uuid)', '  select * into v_member',
   'if not platform_private.activity_ticket_type_enabled(%L,''membership_join'') then return jsonb_build_object(''issued'',false,''alreadyApplied'',false,''reason'',''type_disabled''); end if;'),
  ('issue_fixed_tickets(date,uuid,uuid)', '    v_templates := v_templates + 1;',
   'if not platform_private.activity_ticket_type_enabled(%L,case when v_template.schedule_type=''birthday_month'' then ''birthday'' else ''fixed'' end) then continue; end if;'),
  ('bind_member_referral(text,text,text)', '  v_referral_id :=',
   'if not platform_private.activity_ticket_type_enabled(%L,''referral'') then raise exception ''REFERRAL_REWARD_UNAVAILABLE''; end if;'),
  ('member_invitation_create(text,text)', ' insert into @SCHEMA@.member_invitation_tokens',
   'if not platform_private.activity_ticket_type_enabled(%L,''referral'') then raise exception ''REFERRAL_REWARD_UNAVAILABLE''; end if;'),
  ('member_invitation_claim(text,text)', ' insert into @SCHEMA@.member_invitation_attributions',
   'if not platform_private.activity_ticket_type_enabled(%L,''referral'') then raise exception ''REFERRAL_REWARD_UNAVAILABLE''; end if;')
 ) AS patch(signature,anchor,clause)
 LOOP
  SELECT pg_get_functiondef(format('%I.%s',s,spec.signature)::regprocedure) INTO STRICT src;
  IF position('platform_private.activity_ticket_type_enabled' IN src)>0 THEN CONTINUE; END IF;
  fragment:=replace(spec.anchor,'@SCHEMA@',s);
  guard:=format(spec.clause,s);
  IF position(fragment IN src)=0 OR (length(src)-length(replace(src,fragment,'')))<>length(fragment)
  THEN RAISE EXCEPTION 'EVENT_TICKET_POLICY_WRITER_CONTRACT: %',spec.signature; END IF;
  EXECUTE replace(src,fragment,E'\n  '||guard||E'\n'||fragment);
 END LOOP;
 FOREACH item IN ARRAY ARRAY['event_tickets','fixed_ticket_templates'] LOOP
  EXECUTE format('DROP TRIGGER IF EXISTS activity_ticket_type_guard ON %I.%I',s,item);
  EXECUTE format('CREATE TRIGGER activity_ticket_type_guard BEFORE INSERT OR UPDATE ON %I.%I FOR EACH ROW EXECUTE FUNCTION platform_private.guard_activity_ticket_definition()',s,item);
 END LOOP;
 EXECUTE format('DROP TRIGGER IF EXISTS activity_ticket_type_claim_guard ON %I.event_ticket_claims',s);
 EXECUTE format('CREATE TRIGGER activity_ticket_type_claim_guard BEFORE INSERT ON %I.event_ticket_claims FOR EACH ROW EXECUTE FUNCTION platform_private.guard_activity_ticket_claim_issue()',s);
END $$;
REVOKE ALL ON FUNCTION platform_private.install_activity_ticket_type_policy(text) FROM PUBLIC,anon,authenticated,service_role;

DO $install$
DECLARE s text;
BEGIN
 FOR s IN SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema ~ '^business_[a-f0-9]{32}$' LOOP
  PERFORM platform_private.install_activity_ticket_type_policy(s);
 END LOOP;
END $install$;

ALTER FUNCTION public.platform_provision_business(uuid) RENAME TO platform_provision_business_before_activity_ticket_types;
REVOKE ALL ON FUNCTION public.platform_provision_business_before_activity_ticket_types(uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.platform_provision_business(p_tenant_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE s text;
BEGIN
 PERFORM public.platform_provision_business_before_activity_ticket_types(p_tenant_id);
 SELECT runtime_schema INTO STRICT s FROM platform_private.tenants WHERE id=p_tenant_id;
 PERFORM platform_private.install_activity_ticket_type_policy(s);
END $$;
REVOKE ALL ON FUNCTION public.platform_provision_business(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_provision_business(uuid) TO service_role;
