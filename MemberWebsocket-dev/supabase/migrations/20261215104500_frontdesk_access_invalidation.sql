-- Prompt already-authenticated desk streams to reread their authority.
-- The stream must still run its normal authorization RPC before any output.
-- No staff identities, configuration, or booking data travel in this signal.
create function platform_private.frontdesk_access_invalidate()
returns trigger language plpgsql security definer
set search_path='' set lock_timeout='40ms' as $fn$
declare affected uuid[]; destination text; review_hint boolean:=true;
begin
 if tg_table_schema <> 'platform_private' then return null; end if;

 case tg_table_name
 when 'frontdesk_staff' then
  if old.status <> 'approved' then return null; end if;
  review_hint:=old.permission_mode='review';
  if tg_op='UPDATE' then
   if (new.status,new.permission_mode,new.access_revoked_before)
     is not distinct from (old.status,old.permission_mode,old.access_revoked_before)
   then return null; end if;
  end if;
  affected:=array(
   select old.tenant_id union
   select choice.tenant_id from platform_private.merchant_frontdesk_shared_choices choice
   join platform_private.merchant_frontdesk_shared_source source on source.singleton
     and source.version=choice.source_version and source.tenant_id=old.tenant_id
   where review_hint
  );
 when 'shared_frontdesk_staff' then
  if old.status <> 'approved' then return null; end if;
  if tg_op='UPDATE' then
   if (new.status,new.access_revoked_before) is not distinct from (old.status,old.access_revoked_before)
   then return null; end if;
  end if;
  affected:=array(select g.tenant_id from platform_private.shared_frontdesk_grants g
    where g.staff_id=old.id and (g.can_review or g.can_notify));
 when 'shared_frontdesk_grants' then
  if not (old.can_review or old.can_notify) then return null; end if;
  review_hint:=old.can_review;
  if tg_op='UPDATE' then
   if (new.can_review,new.can_notify,new.access_revoked_before) is not distinct from (old.can_review,old.can_notify,old.access_revoked_before)
   then return null; end if;
  end if;
  affected:=array[old.tenant_id];
 when 'shared_frontdesk_stores' then
  if not old.enabled or not (old.allow_confirm or old.allow_reject or old.allow_notify) then return null; end if;
  review_hint:=old.allow_confirm or old.allow_reject;
  if tg_op='UPDATE' then
   if (new.enabled,new.allow_confirm,new.allow_reject,new.allow_notify,new.access_revoked_before)
     is not distinct from (old.enabled,old.allow_confirm,old.allow_reject,old.allow_notify,old.access_revoked_before)
   then return null; end if;
  end if;
  affected:=array[old.tenant_id];
 when 'shared_frontdesk_merchant_consents' then
  if not old.enabled then return null; end if;
  if tg_op='UPDATE' then
   if (new.enabled,new.access_revoked_before) is not distinct from (old.enabled,old.access_revoked_before)
   then return null; end if;
  end if;
  affected:=array[old.tenant_id];
 when 'merchant_frontdesk_shared_choices' then
  if not exists(select 1 from platform_private.merchant_frontdesk_shared_source source
    where source.singleton and source.version=old.source_version) then return null; end if;
  if tg_op='UPDATE' then
   if new.source_version is not distinct from old.source_version then return null; end if;
  end if;
  affected:=array[old.tenant_id];
 else return null;
 end case;

 for destination in select t.runtime_schema from platform_private.tenants t
  where t.id=any(affected) and t.runtime_schema=('business_'||replace(t.id::text,'-','')) order by t.id
 loop
  begin
   if review_hint then
    perform realtime.send('{}'::jsonb,'invalidate',
      'frontdesk-alert:'||encode(sha256(convert_to(destination,'UTF8')),'hex'),true);
   end if;
   perform realtime.send('{}'::jsonb,'invalidate',
     'frontdesk-access:'||encode(sha256(convert_to(destination,'UTF8')),'hex'),true);
  exception when others then
   -- The private hint is ancillary; permission changes must still commit.
   raise log 'FRONTDESK_ACCESS_INVALIDATION_SKIPPED';
  end;
 end loop;
 return null;
end $fn$;
revoke all on function platform_private.frontdesk_access_invalidate() from public,anon,authenticated,service_role;

create trigger frontdesk_staff_access_invalidation
 after update of status,permission_mode,access_revoked_before or delete on platform_private.frontdesk_staff
 for each row execute function platform_private.frontdesk_access_invalidate();
create trigger shared_frontdesk_staff_access_invalidation
 after update of status,access_revoked_before or delete on platform_private.shared_frontdesk_staff
 for each row execute function platform_private.frontdesk_access_invalidate();
create trigger shared_frontdesk_grant_access_invalidation
 after update of can_review,can_notify,access_revoked_before or delete on platform_private.shared_frontdesk_grants
 for each row execute function platform_private.frontdesk_access_invalidate();
create trigger shared_frontdesk_store_access_invalidation
 after update of enabled,allow_confirm,allow_reject,allow_notify,access_revoked_before or delete on platform_private.shared_frontdesk_stores
 for each row execute function platform_private.frontdesk_access_invalidate();
create trigger shared_frontdesk_consent_access_invalidation
 after update of enabled,access_revoked_before or delete on platform_private.shared_frontdesk_merchant_consents
 for each row execute function platform_private.frontdesk_access_invalidate();
create trigger merchant_frontdesk_choice_access_invalidation
 after update of source_version or delete on platform_private.merchant_frontdesk_shared_choices
 for each row execute function platform_private.frontdesk_access_invalidate();

-- An optional merchant hint is not authority. A server-owned grant row must
-- link the verified person and the exact merchant, including after revocation.
-- The ordinary global portal (no associated merchant) remains on its review
-- status page. The response is never used to authorize bookings or writes.
create function public.platform_shared_frontdesk_review_entry(
 p_actor text,p_channel_id text,p_issuer text,p_issued_at timestamptz,p_slug text
) returns jsonb language plpgsql security definer set search_path='' as $fn$
declare data jsonb; destination text;
begin
 data:=public.platform_shared_frontdesk_bootstrap(p_actor,p_channel_id,p_issuer,p_issued_at);
 if coalesce(p_slug,'') !~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$' or length(p_slug) not between 3 and 40
  or data->>'staff' is null then return data; end if;
 -- Use the same authoritative effective-access result, including feature and
 -- credential cutoffs. Do not recalculate a permissive subset of the rules.
 if exists(select 1 from jsonb_array_elements(coalesce(data->'stores','[]'::jsonb)) store
    where store->>'business'=p_slug) then return data; end if;
 select t.module_line#>>'{booking,frontdesk,pendingRedirectUrl}' into destination
 from platform_private.shared_frontdesk_portal cfg
 join platform_private.shared_frontdesk_staff s on s.login_channel_id=cfg.login_channel_id
   and s.identity_generation=cfg.identity_generation and s.line_user_id=p_actor
 join platform_private.shared_frontdesk_grants g on g.staff_id=s.id
 join platform_private.shared_frontdesk_stores store on store.tenant_id=g.tenant_id
 join platform_private.shared_frontdesk_merchant_consents consent on consent.tenant_id=store.tenant_id
 join platform_private.tenants t on t.id=store.tenant_id and t.slug=p_slug
 where cfg.singleton and cfg.enabled and cfg.login_channel_id=p_channel_id
  and t.status='active' and (t.expires_at is null or t.expires_at>clock_timestamp());
 if destination is not null then data:=data||jsonb_build_object('pendingRedirectUrl',destination); end if;
 return data;
end $fn$;
revoke all on function public.platform_shared_frontdesk_review_entry(text,text,text,timestamptz,text) from public,anon,authenticated;
grant execute on function public.platform_shared_frontdesk_review_entry(text,text,text,timestamptz,text) to service_role;
notify pgrst,'reload schema';

-- Dedicated private access topic: unlike the review stream, this contains
-- neither booking invalidations nor booking rows. Uses the same idle gate.
create function public.platform_frontdesk_access_snapshot(
 p_surface text,p_source uuid,p_slug text,p_actor text,p_channel_id text,p_issued_at timestamptz
) returns jsonb language plpgsql security definer set search_path='' as $fn$
declare t platform_private.tenants; state jsonb; target uuid;
begin
 if p_actor is null or p_channel_id is null or p_issued_at is null then
  raise exception 'PLATFORM_INVALID_INPUT';
 end if;
 case p_surface
 when 'local' then
  if p_source is null or p_slug is not null then raise exception 'PLATFORM_INVALID_INPUT'; end if;
  state:=public.platform_frontdesk_request(p_source,p_actor,p_channel_id,p_issued_at,'bootstrap','{}');
  if state#>>'{staff,status}' is distinct from 'approved' then raise exception 'FRONTDESK_REVIEW_REQUIRED'; end if;
  select * into strict t from platform_private.tenants where id=p_source;
 when 'shared' then
  if p_source is not null or coalesce(p_slug,'') !~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$'
     or length(p_slug) not between 3 and 40 then raise exception 'PLATFORM_INVALID_INPUT'; end if;
  select id into target from platform_private.tenants where slug=p_slug;
  if not found then raise exception 'SHARED_FRONTDESK_STORE_FORBIDDEN'; end if;
  t:=platform_private.require_shared_frontdesk_store(p_actor,p_channel_id,'https://access.line.me',p_issued_at,target,'notify');
 else raise exception 'PLATFORM_INVALID_INPUT';
 end case;
 if t.id is null or t.runtime_schema is distinct from ('business_'||replace(t.id::text,'-','')) then
  raise exception 'PLATFORM_INVALID_INPUT';
 end if;
 return jsonb_build_object('topic','frontdesk-access:'||encode(sha256(convert_to(t.runtime_schema,'UTF8')),'hex'));
end $fn$;
revoke all on function public.platform_frontdesk_access_snapshot(text,uuid,text,text,text,timestamptz) from public,anon,authenticated;
grant execute on function public.platform_frontdesk_access_snapshot(text,uuid,text,text,text,timestamptz) to service_role;
notify pgrst,'reload schema';
