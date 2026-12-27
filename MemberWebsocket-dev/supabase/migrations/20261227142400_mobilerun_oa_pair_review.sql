-- TEST only. Display an already-masked pair during its original witness
-- window. No uploader, worker grant, image collection or confirmation path.
-- There is deliberately no live producer until provenance can be established.
create function platform_private.mobilerun_oa_review_crop(p jsonb)
returns boolean language plpgsql immutable set search_path='' as $$
declare w integer; h integer;
begin
 if jsonb_typeof(p) is distinct from 'object' or p-'width'-'height'-'rgb'<>'{}'::jsonb
  or jsonb_typeof(p->'width') is distinct from 'number' or jsonb_typeof(p->'height') is distinct from 'number'
  or jsonb_typeof(p->'rgb') is distinct from 'string' or p->>'width' !~ '^[1-9][0-9]{0,3}$'
  or p->>'height' !~ '^[1-9][0-9]{0,3}$' then return false;end if;
 w:=(p->>'width')::integer;h:=(p->>'height')::integer;
 -- Fixed RGB triplets, no external references, encoders or metadata.
 return w<=2048 and h<=2048 and w*h<=160000 and octet_length(p->>'rgb')=w*h*4
  and p->>'rgb' ~ '^[A-Za-z0-9+/]+$';
end $$;
revoke all on function platform_private.mobilerun_oa_review_crop(jsonb) from public,anon,authenticated,service_role;

-- One operation, one device and one observation lease. Deleting the trial
-- (revoke, finish or the existing idle prune) also erases the review row.
-- An incomplete operation holds a missing-side marker and NO pixels.
create table platform_private.mobilerun_oa_review_pairs (
 device uuid primary key references platform_private.mobilerun_oa_trials(device) on delete cascade,
 observation_lease uuid not null unique,
 operation_id uuid not null unique default gen_random_uuid(),
 reply_reference uuid not null,
 first_at timestamptz not null, jumped_at timestamptz not null, second_at timestamptz not null,
 first_crop jsonb, second_crop jsonb, missing text,
 check(first_at<jumped_at and jumped_at<second_at and second_at-first_at<=interval '2 minutes'),
 check(operation_id not in (device,observation_lease,reply_reference)),
 check(case when missing is null then
   platform_private.mobilerun_oa_review_crop(first_crop) and platform_private.mobilerun_oa_review_crop(second_crop)
  else missing in ('first','second') and first_crop is null and second_crop is null end)
);
alter table platform_private.mobilerun_oa_review_pairs enable row level security;
revoke all on platform_private.mobilerun_oa_review_pairs from public,anon,authenticated,service_role;

-- A review is NOT evidence for the booking transaction. Restrict both the
-- list and detail to the original root, one live dedicated route, and a
-- finished, still-unexpired observation. A rotated permit cannot read it.
create function public.mobilerun_private_reply_evidence(
 p_action text,p_tenant uuid,p_actor text,p_operation uuid
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
 dest uuid; expected_epoch uuid; scope jsonb; entry jsonb; items jsonb:='[]';
 tr platform_private.mobilerun_oa_trials; photo record;
 expiry timestamptz; deadline timestamptz;
begin
 if p_action is distinct from 'read' or p_tenant is null then return null;end if;
 perform platform_private.mobilerun_require_platform_root(p_actor);
 if not pg_try_advisory_xact_lock(1936588913,1) then return null;end if;
 select d.destination_id,d.route_epoch,least(g.expires_at,t.expires_at),
  jsonb_build_object('tenantId',t.id,
   'roomKey',encode(sha256(uuid_send(d.destination_id)||uuid_send(d.route_epoch)),'hex'),
   'authorizationVersion',encode(sha256(timestamptz_send(g.granted_at)||timestamptz_send(g.expires_at)),'hex'))
 into dest,expected_epoch,deadline,scope
 from platform_private.tenants t
 join platform_private.mobilerun_booking_relay_lanes l on l.tenant_id=t.id and l.enabled
 cross join lateral platform_private.mobilerun_destination_targets(t.id) d
 join platform_private.mobilerun_contact_grants g on g.tenant_id=t.id
  and g.destination_id=d.destination_id and g.route_epoch=d.route_epoch
 where t.id=p_tenant and t.status='active' and t.features->'booking'='true'::jsonb
  and (t.expires_at is null or t.expires_at>clock_timestamp())
  and d.route_mode='dedicated' and (select count(*) from platform_private.mobilerun_destination_targets(t.id))=1
  and platform_private.mobilerun_current_contact_grant(t.id,d.destination_id,d.route_epoch,null,clock_timestamp())
 for share of t,l,g nowait;
 if scope is null then return null;end if;

 for tr in select w.* from platform_private.mobilerun_oa_trials w
  join platform_private.mobilerun_oa_review_pairs e on e.device=w.device and e.observation_lease=w.lease
  where w.tenant_id=p_tenant and w.destination_id=dest and w.epoch=expected_epoch
   and w.principal=sha256(convert_to(w.salt::text||p_actor,'UTF8'))
   and w.mode='observe' and w.finished_at is not null and w.expires_at>clock_timestamp()
   and w.jump_permit=w.permit and w.jump_attempt=w.permit
   and cardinality(w.jobs)=1 and cardinality(w.matched)=1 and e.reply_reference=w.matched[1]
   and w.matched[1]=(w.scope#>>'{entries,0,ref}')::uuid
   and e.first_at>=w.witnessed_at and e.second_at<=w.finished_at
   and (p_operation is null or e.operation_id=p_operation)
  order by e.first_at desc,e.operation_id limit 20 for share of w,e nowait
 loop
  if platform_private.mobilerun_oa_scope(tr) is distinct from tr.scope then continue;end if;
  expiry:=least(deadline,tr.expires_at,tr.witnessed_at+interval '2 minutes');
  if expiry<=clock_timestamp() then continue;end if;
  select operation_id,first_at,missing,
    case when p_operation is not null then first_crop end as a,
    case when p_operation is not null then second_crop end as b
   into strict photo from platform_private.mobilerun_oa_review_pairs where device=tr.device;
  entry:=jsonb_build_object('operationId',photo.operation_id,'roomNumber',1,'missing',photo.missing,
   'capturedAt',floor(extract(epoch from photo.first_at)*1000)::bigint,
   'expiresAt',floor(extract(epoch from expiry)*1000)::bigint);
  if p_operation is not null then
   return scope||entry||jsonb_build_object('first',photo.a,'second',photo.b);
  end if;
  items:=items||entry;
 end loop;
 if p_operation is not null then return null;end if;
 return scope||jsonb_build_object('items',items);
exception when lock_not_available then return null;
end $$;
revoke all on function public.mobilerun_private_reply_evidence(text,uuid,text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.mobilerun_private_reply_evidence(text,uuid,text,uuid) to service_role;
notify pgrst,'reload schema';
