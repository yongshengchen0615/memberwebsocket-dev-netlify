-- Disposable PG17 fixture only. Installed after 449-private-notices.sql.
do $guard$
begin
 if current_database() !~ '^ci_booking_[0-9a-f]{32}$' then raise exception 'DISPOSABLE_DB_REQUIRED';end if;
end $guard$;

-- A real transition consumes the opportunity even when its policy is off.
-- A row created before observation is never advanced by a later change.
create table isolated_449.first_events (
 tenant_id uuid not null, event_key text not null, origin_id uuid not null,
 phase text not null check (phase in ('legacy','pending','observed','closed')),
 previous_status text, actor_id uuid, recipient_id uuid, transition_xid xid8, audit_id text,
 eligible boolean not null default false,
 primary key(tenant_id,event_key), unique(tenant_id,audit_id)
);
alter table isolated_449.first_events enable row level security;
revoke all on isolated_449.first_events from public,anon,authenticated,service_role;

create table isolated_449.reward_settings (
 tenant_id uuid not null, source text not null check(source in ('membership_join','referral')),
 enabled boolean not null, primary key(tenant_id,source)
);
alter table isolated_449.reward_settings enable row level security;
revoke all on isolated_449.reward_settings from public,anon,authenticated,service_role;

create function isolated_449.observe_transition()
returns trigger language plpgsql security definer set search_path='' as $$
declare
 shop uuid := tg_argv[0]::uuid;
 k text;
 actor uuid;
 recipient uuid;
 previous text;
 valid boolean;
begin
 if tg_table_schema <> 'business_'||replace(shop::text,'-','') then raise exception 'SHOP_MISMATCH';end if;
 if tg_table_name='members' then
   k:='membership_join:'||new.id;
   if tg_op='INSERT' then
     insert into isolated_449.first_events(tenant_id,event_key,origin_id,phase)
     values(shop,k,new.id,case when new.membership_status='pending' and new.joined_at is null
       then 'pending' else 'legacy' end) on conflict do nothing;
     return new;
   end if;
   if new.membership_status<>'active' then return new;end if;
   previous:=old.membership_status;
   valid:=previous='pending' and old.joined_at is null and new.joined_at=now();
   actor:=new.id;
   recipient:=new.id;
 elsif tg_table_name='member_friendships' then
   k:='referral:'||least(new.member_a,new.member_b)||':'||greatest(new.member_a,new.member_b);
   if tg_op='INSERT' then
     -- When neither member was observed from creation, missing records do
     -- not prove a never-before-seen pair. No scan by mutable LINE binding.
     insert into isolated_449.first_events(tenant_id,event_key,origin_id,phase)
     values(shop,k,new.id,case when new.status='pending' and exists(
       select 1 from isolated_449.first_events where tenant_id=shop and phase='closed' and audit_id is not null
       and event_key in ('membership_join:'||new.member_a,'membership_join:'||new.member_b)
     ) then 'pending' else 'legacy' end) on conflict do nothing;
     return new;
   end if;
   if new.status<>'accepted' then return new;end if;
   previous:=old.status;
   valid:=previous='pending' and old.requested_by=new.requested_by
     and old.member_a=new.member_a and old.member_b=new.member_b and new.updated_at=now();
   recipient:=new.requested_by;
   actor:=case when recipient=new.member_a then new.member_b else new.member_a end;
 else
   raise exception 'UNEXPECTED_SOURCE';
 end if;
 update isolated_449.first_events set phase=case when valid then 'observed' else 'closed' end,
   transition_xid=pg_current_xact_id(),previous_status=previous,actor_id=actor,recipient_id=recipient,
   eligible=valid is true and exists(
     select 1 from isolated_449.reward_settings where tenant_id=shop and source=split_part(k,':',1) and enabled
   )
 where tenant_id=shop and event_key=k and origin_id=new.id and phase='pending';
 return new;
end $$;
revoke all on function isolated_449.observe_transition() from public,anon,authenticated,service_role;

create function isolated_449.watch(p_tenant uuid)
returns void language plpgsql set search_path='' as $$
declare s text;
begin
 select runtime_schema into strict s from platform_private.tenants where id=p_tenant
   and runtime_schema='business_'||replace(p_tenant::text,'-','');
 execute format('lock table %1$I.members,%1$I.member_friendships in share row exclusive mode',s);
 execute format($seed$
   insert into isolated_449.first_events(tenant_id,event_key,origin_id,phase)
   select $1,'membership_join:'||id,id,'legacy' from %1$I.members
   union all select $1,'referral:'||least(member_a,member_b)||':'||greatest(member_a,member_b),id,'legacy'
     from %1$I.member_friendships
   on conflict do nothing
 $seed$,s) using p_tenant;
 execute format('create trigger first_admission after insert or update of membership_status on %I.members
   for each row execute function isolated_449.observe_transition(%L)',s,p_tenant);
 execute format('create trigger first_pair after insert or update of status on %I.member_friendships
   for each row execute function isolated_449.observe_transition(%L)',s,p_tenant);
end $$;
revoke all on function isolated_449.watch(uuid) from public,anon,authenticated,service_role;
