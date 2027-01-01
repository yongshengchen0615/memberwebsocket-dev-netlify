-- #518. Personal display preferences never modify the administrator's
-- booking_allowed_technician_ids, primary requirements, bookings or schedules.
-- No row is created for an existing or new shop until its first explicit
-- save. No new technician is ever added implicitly, including a primary.
create table platform_private.member_join_technician_settings (
 tenant_id uuid primary key references platform_private.tenants(id) on delete cascade,
 enabled boolean not null default false,
 visible_ids uuid[] not null default '{}',
 version integer not null check(version>0),
 updated_at timestamptz not null default clock_timestamp()
);
alter table platform_private.member_join_technician_settings enable row level security;
revoke all on platform_private.member_join_technician_settings from public,anon,authenticated,service_role;

-- Install after provisioning so each reader uses a fixed, verified schema.
create function platform_private.install_member_preferred_technicians(s text)
returns void language plpgsql security definer set search_path='' as $install$
declare tenant uuid; src text;
begin
 if s is distinct from 'public' then
   select id into strict tenant from platform_private.tenants
    where runtime_schema=s and s='business_'||replace(id::text,'-','');
 end if;
 execute format('alter table %I.members add column if not exists preferred_technician_ids uuid[] not null default ''{}''',s);

 -- The admin settings list and membership filters share one projection.
 -- Only the two checked definer entry points can read the full list.
 execute format($sql$
   create or replace function %1$I.member_preference_roster()
   returns table("technicianId" uuid, name text, exclusive boolean)
   language plpgsql stable set search_path='' as $fn$
   declare shop constant uuid := %2$L;
   begin
    return query
     select k.id,k.name::text,coalesce(k.id=any(cfg.primary_technician_ids),false)
       from %1$I.booking_technicians k
       join %1$I.booking_settings cfg on cfg.id=1
      where k.is_active and (to_jsonb(k)->>'removed_at') is null
        and (shop is null or not platform_private.member_booking_technician_suspended(shop,k.id))
        and exists(select 1 from %1$I.booking_services svc
          where svc.is_active and svc.deleted_at is null and svc.id<>'00000000-0000-4000-8000-000000000010'
            and (k.allowed_service_ids is null or svc.id=any(k.allowed_service_ids)))
      order by k.sort_order,k.created_at,k.id;
   end;
   $fn$;
 $sql$,s,tenant);
 execute format('revoke all on function %I.member_preference_roster() from public,anon,authenticated,service_role',s);

 execute format($sql$
   create or replace function %1$I.member_technician_choices(p_actor text,p_joining boolean default false)
   returns table("technicianId" uuid, name text, exclusive boolean, preferred boolean)
   language plpgsql stable security definer set search_path='' as $fn$
   declare shop constant uuid := %2$L;
   begin
    if shop is not null and not exists (
      select 1 from platform_private.tenants t where t.id=shop and t.runtime_schema=%1$L
        and t.status='active' and t.features->'booking'='true'::jsonb
        and t.features->'membership'='true'::jsonb
        -- #493 is optional on older installations. Null or missing means no lower bound.
        and coalesce((to_jsonb(t)->>'starts_at')::timestamptz<=statement_timestamp(),true)
        and (t.expires_at is null or t.expires_at>statement_timestamp())
    ) then return; end if;
    -- The consent RPC activates the member before validating preferences.
    -- Always enforce the shop allowlist on that path, even after activation.
    return query
     select k."technicianId",k.name,k.exclusive,k."technicianId"=any(m.preferred_technician_ids)
       from %1$I.members m
       cross join %1$I.member_preference_roster() k
       left join platform_private.member_join_technician_settings j on j.tenant_id=shop
      where m.line_user_id=p_actor and m.status='active' and m.membership_status in ('pending','active')
        and (m.booking_allowed_technician_ids is null or k."technicianId"=any(m.booking_allowed_technician_ids))
        and ((m.membership_status='active' and p_joining is false)
          or (j.enabled and k."technicianId"=any(j.visible_ids)));
   end;
   $fn$;
 $sql$,s,tenant);

 -- Recheck under the existing membership row lock. A technician who left
 -- during signup must not prevent enrollment or be saved as a preference.
 -- When editing, reject a stale list instead of silently clearing choices.
 execute format($sql$
   create or replace function %1$I.member_preference_selection(p_actor text,requested jsonb,joining boolean)
   returns uuid[] language plpgsql stable set search_path='' as $fn$
   declare ids uuid[]; accepted uuid[]; has_roster boolean;
   begin
    if jsonb_typeof(requested) is distinct from 'array' then raise exception 'INVALID_PROFILE_FIELDS'; end if;
    if jsonb_array_length(requested)>500 or exists (
      select 1 from jsonb_array_elements(requested) item where jsonb_typeof(item)<>'string'
         or (item#>>'{}') !~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$'
    ) then raise exception 'INVALID_PROFILE_FIELDS'; end if;
    select array(select distinct value::uuid from jsonb_array_elements_text(requested) order by 1) into ids;
    if cardinality(ids)<>jsonb_array_length(requested) then raise exception 'INVALID_PROFILE_FIELDS'; end if;
    select count(*)>0,coalesce(array_agg(c."technicianId" order by c."technicianId")
      filter (where c."technicianId"=any(ids)),'{}'::uuid[])
      into has_roster,accepted from %1$I.member_technician_choices(p_actor,joining) c;
    -- Even [] cannot clear preferences after the member lost roster access.
    if joining is not true and (not has_roster or ids<>accepted) then raise exception 'INVALID_PROFILE_FIELDS'; end if;
    return accepted;
   end;
   $fn$;
 $sql$,s);
 execute format('revoke all on function %1$I.member_technician_choices(text,boolean), %1$I.member_preference_selection(text,jsonb,boolean) from public, anon, authenticated',s);
 execute format('grant execute on function %1$I.member_technician_choices(text,boolean), %1$I.member_preference_selection(text,jsonb,boolean) to service_role',s);

 -- Patch the installed definitions, preserving tenant-specific consent,
 -- birthday, OTP, audit and grant logic. Contract drift aborts the migration.
 src:=pg_get_functiondef(format('%I.accept_membership_terms_api(jsonb)',s)::regprocedure);
 if strpos(src,'member_preference_selection(')=0 then
   src:=platform_private.booking_roster_replace_once(src,'v_line_user_id text;','v_line_user_id text; joined boolean;');
   src:=platform_private.booking_roster_replace_once(src,format('return %I.accept_membership_terms(',s),
      format('joined := %I.accept_membership_terms(',s));
   src:=platform_private.booking_roster_replace_once(src,$old$v_salutation
  );$old$,format($new$v_salutation
  );
  if joined and p_payload ? 'preferredTechnicianIds' then
    update %1$I.members set preferred_technician_ids=%1$I.member_preference_selection(
       v_line_user_id,p_payload->'preferredTechnicianIds',true)
    where line_user_id=v_line_user_id and cardinality(preferred_technician_ids)=0;
  end if;
  return joined;$new$,s));
   execute src;
 end if;

 src:=pg_get_functiondef(format('%I.member_save_confirmed_profile(text,timestamptz,jsonb,text,boolean)',s)::regprocedure);
 if strpos(src,'member_preference_selection(')=0 then
   src:=platform_private.booking_roster_replace_once(src,'v_changed text[];', 'v_changed text[]; v_preferences uuid[];');
   src:=platform_private.booking_roster_replace_once(src,
      $old$'surname','salutation','birthday','phone'$old$,
      $new$'surname','salutation','birthday','phone','preferredTechnicianIds'$new$);
   src:=platform_private.booking_roster_replace_once(src,'v_changed := array_remove(ARRAY[',format($new$
  v_preferences := case when p_fields ? 'preferredTechnicianIds'
    then %I.member_preference_selection(p_actor,p_fields->'preferredTechnicianIds',false)
    else m.preferred_technician_ids end;
  v_changed := array_remove(ARRAY[
    case when v_preferences is distinct from m.preferred_technician_ids then 'preferredTechnicianIds' end,$new$,s));
   src:=platform_private.booking_roster_replace_once(src,'SET birthday = v_birthday,',
      'SET preferred_technician_ids = v_preferences, birthday = v_birthday,');
   execute src;
 end if;
end;
$install$;
revoke all on function platform_private.install_member_preferred_technicians(text) from public,anon,authenticated,service_role;

create function platform_private.provision_member_preferred_technicians()
returns trigger language plpgsql security definer set search_path='' as $provision$
begin
 if new.runtime_schema is not null and (tg_op='INSERT' or new.runtime_schema is distinct from old.runtime_schema) then
   perform platform_private.install_member_preferred_technicians(new.runtime_schema);
 end if;
 return null;
end;
$provision$;
revoke all on function platform_private.provision_member_preferred_technicians() from public,anon,authenticated,service_role;
create trigger zzzz_member_preferred_technicians after insert or update of runtime_schema on platform_private.tenants
 for each row execute function platform_private.provision_member_preferred_technicians();

do $existing$
declare s text;
begin
 perform platform_private.install_member_preferred_technicians('public');
 for s in select runtime_schema from platform_private.tenants where runtime_schema is not null order by runtime_schema loop
   perform platform_private.install_member_preferred_technicians(s);
 end loop;
end;
$existing$;
notify pgrst,'reload schema';
