-- #528 | New booking and direct cancellation forwarding, one separately bound phone.
-- Final forwarding definitions from #1100 / #1108 on f9f1a181. New installation only.
-- No legacy destinations, readers, confirmation, customer data, grants or cron jobs are seeded.
-- Private state and public service RPCs are installed atomically by the release runner.
-- Only an explicit authenticated root save attaches a merchant audit trigger.

CREATE TABLE platform_private.line_forward_booking_relay_jobs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    booking_id uuid NOT NULL,
    booking_version timestamp with time zone NOT NULL,
    event_kind text DEFAULT 'created'::text NOT NULL,
    status text DEFAULT 'queued'::text NOT NULL,
    provider_task_id text,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    webhook_seen boolean DEFAULT false NOT NULL,
    event_payload jsonb,
    acceptance_only boolean DEFAULT false NOT NULL,
    destination_id uuid,
    chat_name text COLLATE pg_catalog."C",
    route_epoch uuid,
    route_mode text,
    failure_reason text,
    quota_state text,
    pending_room_cancel jsonb,
    paired_original_id uuid,
    stop_review_pending boolean DEFAULT false NOT NULL,
    review_terminal_status text,
    review_lease uuid,
    review_device_cycle uuid,
    review_cancel_version timestamp with time zone,
    preflight_lease uuid,
    preflight_deferred_at timestamp with time zone,
    CONSTRAINT line_forward_booking_relay_jobs_check CHECK (((status <> 'running'::text) OR (provider_task_id IS NOT NULL))),
    CONSTRAINT line_forward_booking_relay_jobs_event_kind_check CHECK ((event_kind = ANY (ARRAY['created'::text, 'cancelled'::text]))),
    CONSTRAINT line_forward_booking_relay_jobs_failure_reason_check CHECK ((failure_reason = ANY (ARRAY['chat_not_found'::text, 'chat_ambiguous'::text, 'login_required'::text, 'uncertain'::text, 'route_revoked'::text, 'contact_authorization_missing'::text, 'quota_exhausted'::text, 'booking_cancelled'::text]))),
    CONSTRAINT line_forward_booking_relay_jobs_provider_task_id_check CHECK (((provider_task_id IS NULL) OR (provider_task_id ~ '^[a-zA-Z0-9-]{1,100}$'::text))),
    CONSTRAINT line_forward_booking_relay_jobs_quota_state_check CHECK ((quota_state = ANY (ARRAY['reserved'::text, 'charged'::text, 'released'::text, 'included'::text]))),
    CONSTRAINT line_forward_booking_relay_jobs_route_mode_check CHECK ((route_mode = ANY (ARRAY['dedicated'::text, 'shared'::text]))),
    CONSTRAINT line_forward_booking_relay_jobs_status_check CHECK ((status = ANY (ARRAY['queued'::text, 'submitting'::text, 'running'::text, 'sent'::text, 'review'::text, 'cancelled'::text]))),
    CONSTRAINT line_forward_job_destination_snapshot CHECK ((((destination_id IS NULL) AND (chat_name IS NULL) AND (route_epoch IS NULL) AND (route_mode IS NULL)) OR ((destination_id IS NOT NULL) AND (chat_name IS NOT NULL) AND (route_epoch IS NOT NULL) AND (route_mode IS NOT NULL) AND (NOT acceptance_only)))),
    CONSTRAINT line_forward_pair_direction CHECK ((((pending_room_cancel IS NULL) OR ((event_kind = 'created'::text) AND (destination_id IS NOT NULL) AND (jsonb_typeof(pending_room_cancel) = 'object'::text) AND (pending_room_cancel ?& ARRAY['version'::text, 'payload'::text, 'credit'::text]) AND ((pending_room_cancel ->> 'credit'::text) IS NOT NULL) AND ((pending_room_cancel ->> 'credit'::text) = ANY (ARRAY['reserved'::text, 'included'::text, 'unlimited'::text])))) AND ((paired_original_id IS NULL) OR ((event_kind = 'cancelled'::text) AND (destination_id IS NOT NULL) AND (NOT acceptance_only))) AND ((quota_state IS DISTINCT FROM 'included'::text) OR (paired_original_id IS NOT NULL)))),
    CONSTRAINT line_forward_review_proof_complete CHECK ((((review_terminal_status IS NULL) AND (review_lease IS NULL) AND (review_device_cycle IS NULL)) OR ((review_terminal_status IS NOT NULL) AND (review_terminal_status = ANY (ARRAY['completed'::text, 'failed'::text, 'cancelled'::text])) AND (review_lease IS NOT NULL) AND (review_device_cycle IS NOT NULL) AND (provider_task_id IS NOT NULL))))
);
REVOKE ALL ON platform_private.line_forward_booking_relay_jobs FROM PUBLIC, anon, authenticated, service_role;
ALTER TABLE platform_private.line_forward_booking_relay_jobs ADD CONSTRAINT forward_dedicated_only CHECK (destination_id IS NOT NULL AND route_mode='dedicated' AND NOT acceptance_only);

COMMENT ON COLUMN platform_private.line_forward_booking_relay_jobs.paired_original_id IS 'Exact same-room creation receipt. Included cancellations share only that charged receipt.';

CREATE TABLE platform_private.line_forward_booking_relay_lanes (
    tenant_id uuid NOT NULL,
    enabled boolean DEFAULT false NOT NULL,
    phase text DEFAULT 'off'::text NOT NULL,
    lease_id uuid,
    lease_until timestamp with time zone,
    idle_since timestamp with time zone,
    phase_changed_at timestamp with time zone,
    CONSTRAINT line_forward_booking_relay_lanes_check CHECK (((lease_until IS NULL) = (lease_id IS NULL))),
    CONSTRAINT line_forward_booking_relay_lanes_phase_check CHECK ((phase = ANY (ARRAY['off'::text, 'starting'::text, 'owned'::text, 'stopping'::text, 'review'::text])))
);
REVOKE ALL ON platform_private.line_forward_booking_relay_lanes FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE platform_private.line_forward_contact_grants (
    tenant_id uuid NOT NULL,
    destination_id uuid NOT NULL,
    route_epoch uuid NOT NULL,
    booking_id uuid,
    granted_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    confirmed_by text,
    confirmed_revision uuid,
    CONSTRAINT line_forward_contact_grants_check CHECK ((expires_at > granted_at))
);
REVOKE ALL ON platform_private.line_forward_contact_grants FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE platform_private.line_forward_destination_bindings (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    list_id uuid NOT NULL,
    chat_name text NOT NULL COLLATE pg_catalog."C",
    "position" smallint NOT NULL,
    active boolean DEFAULT true NOT NULL,
    CONSTRAINT line_forward_destination_bindings_chat_name_check CHECK (((char_length(chat_name) >= 1) AND (char_length(chat_name) <= 120))),
    CONSTRAINT line_forward_destination_bindings_position_check CHECK ((("position" >= 1) AND ("position" <= 20)))
);
REVOKE ALL ON platform_private.line_forward_destination_bindings FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE platform_private.line_forward_destination_lists (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid,
    revision uuid
);
REVOKE ALL ON platform_private.line_forward_destination_lists FROM PUBLIC, anon, authenticated, service_role;
ALTER TABLE platform_private.line_forward_destination_lists ALTER COLUMN tenant_id SET NOT NULL;

CREATE TABLE platform_private.line_forward_device_webhook_receipts (
    event_id uuid NOT NULL,
    received_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);
REVOKE ALL ON platform_private.line_forward_device_webhook_receipts FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE platform_private.line_forward_dispatch_events (
    tenant_id uuid NOT NULL,
    booking_id uuid NOT NULL,
    event_kind text NOT NULL,
    recorded_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    deferred_cancel jsonb,
    reply_reference uuid,
    force_all_rooms boolean DEFAULT false NOT NULL,
    CONSTRAINT line_forward_dispatch_events_check CHECK (((deferred_cancel IS NULL) OR ((event_kind = 'cancelled'::text) AND (jsonb_typeof(deferred_cancel) = 'object'::text)))),
    CONSTRAINT line_forward_dispatch_events_check1 CHECK (((reply_reference IS NULL) OR (event_kind = 'created'::text))),
    CONSTRAINT line_forward_dispatch_events_check2 CHECK (((NOT force_all_rooms) OR (event_kind = 'created'::text))),
    CONSTRAINT line_forward_dispatch_events_event_kind_check CHECK ((event_kind = ANY (ARRAY['created'::text, 'cancelled'::text])))
);
REVOKE ALL ON platform_private.line_forward_dispatch_events FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON COLUMN platform_private.line_forward_dispatch_events.deferred_cancel IS 'Transient cancellation facts while a same-reservation original task remains in flight; cleared after the terminal outcome. No contact attributes.';

CREATE TABLE platform_private.line_forward_force_room_settings (
    tenant_id uuid NOT NULL,
    enabled boolean DEFAULT false NOT NULL,
    revision uuid DEFAULT gen_random_uuid() NOT NULL
);
REVOKE ALL ON platform_private.line_forward_force_room_settings FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE platform_private.line_forward_merchant_quota_changes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    actor text NOT NULL,
    action text NOT NULL,
    amount integer NOT NULL,
    before_value jsonb NOT NULL,
    after_value jsonb NOT NULL,
    changed_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT line_forward_merchant_quota_changes_action_check CHECK ((action = ANY (ARRAY['set'::text, 'topup'::text, 'increase'::text, 'decrease'::text, 'unlimited-on'::text, 'unlimited-off'::text]))),
    CONSTRAINT line_forward_merchant_quota_changes_amount_check CHECK ((amount >= 0))
);
REVOKE ALL ON platform_private.line_forward_merchant_quota_changes FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE platform_private.line_forward_merchant_quotas (
    tenant_id uuid NOT NULL,
    unlimited boolean DEFAULT true NOT NULL,
    remaining integer DEFAULT 0 NOT NULL,
    reserved integer DEFAULT 0 NOT NULL,
    revision uuid,
    CONSTRAINT line_forward_merchant_quotas_coverage_check CHECK ((remaining >= reserved)),
    CONSTRAINT line_forward_merchant_quotas_remaining_check CHECK ((remaining >= 0)),
    CONSTRAINT line_forward_merchant_quotas_reserved_check CHECK ((reserved >= 0))
);
REVOKE ALL ON platform_private.line_forward_merchant_quotas FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE platform_private.line_forward_device_cycle (
    singleton boolean DEFAULT true NOT NULL,
    phone_cycle uuid,
    cycle_started_at timestamp with time zone,
    cycle_managed boolean DEFAULT false NOT NULL,
    cycle_tenant uuid,
    CONSTRAINT line_forward_device_cycle_singleton_check CHECK (singleton)
);
REVOKE ALL ON platform_private.line_forward_device_cycle FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE platform_private.line_forward_route_modes (
    tenant_id uuid NOT NULL,
    mode text DEFAULT 'off'::text NOT NULL,
    epoch uuid,
    CONSTRAINT line_forward_route_modes_mode_check CHECK ((mode = ANY (ARRAY['off'::text, 'dedicated'::text, 'shared'::text])))
);
REVOKE ALL ON platform_private.line_forward_route_modes FROM PUBLIC, anon, authenticated, service_role;
ALTER TABLE platform_private.line_forward_route_modes ADD CONSTRAINT forward_per_shop CHECK (mode IN ('dedicated','off'));

ALTER TABLE ONLY platform_private.line_forward_booking_relay_jobs
    ADD CONSTRAINT line_forward_booking_relay_jobs_pkey PRIMARY KEY (id);

ALTER TABLE ONLY platform_private.line_forward_booking_relay_lanes
    ADD CONSTRAINT line_forward_booking_relay_lanes_pkey PRIMARY KEY (tenant_id);

ALTER TABLE ONLY platform_private.line_forward_contact_grants
    ADD CONSTRAINT line_forward_contact_grants_pkey PRIMARY KEY (tenant_id, destination_id, route_epoch);

ALTER TABLE ONLY platform_private.line_forward_destination_bindings
    ADD CONSTRAINT line_forward_destination_bindings_pkey PRIMARY KEY (id);

ALTER TABLE ONLY platform_private.line_forward_destination_lists
    ADD CONSTRAINT line_forward_destination_lists_pkey PRIMARY KEY (id);

ALTER TABLE ONLY platform_private.line_forward_destination_lists
    ADD CONSTRAINT line_forward_destination_lists_tenant_id_key UNIQUE NULLS NOT DISTINCT (tenant_id);

ALTER TABLE ONLY platform_private.line_forward_device_webhook_receipts
    ADD CONSTRAINT line_forward_device_webhook_receipts_pkey PRIMARY KEY (event_id);

ALTER TABLE ONLY platform_private.line_forward_dispatch_events
    ADD CONSTRAINT line_forward_dispatch_events_pkey PRIMARY KEY (tenant_id, booking_id, event_kind);

ALTER TABLE ONLY platform_private.line_forward_booking_relay_jobs
    ADD CONSTRAINT line_forward_event_destination_once UNIQUE NULLS NOT DISTINCT (tenant_id, booking_id, event_kind, destination_id);

ALTER TABLE ONLY platform_private.line_forward_force_room_settings
    ADD CONSTRAINT line_forward_force_room_settings_pkey PRIMARY KEY (tenant_id);

ALTER TABLE ONLY platform_private.line_forward_merchant_quota_changes
    ADD CONSTRAINT line_forward_merchant_quota_changes_pkey PRIMARY KEY (id);

ALTER TABLE ONLY platform_private.line_forward_merchant_quotas
    ADD CONSTRAINT line_forward_merchant_quotas_pkey PRIMARY KEY (tenant_id);

ALTER TABLE ONLY platform_private.line_forward_device_cycle
    ADD CONSTRAINT line_forward_device_cycle_pkey PRIMARY KEY (singleton);

ALTER TABLE ONLY platform_private.line_forward_route_modes
    ADD CONSTRAINT line_forward_route_modes_pkey PRIMARY KEY (tenant_id);

CREATE UNIQUE INDEX line_forward_destination_active_title ON platform_private.line_forward_destination_bindings USING btree (list_id, chat_name) WHERE active;

CREATE INDEX line_forward_device_webhook_receipts_expiry ON platform_private.line_forward_device_webhook_receipts USING btree (received_at);

CREATE UNIQUE INDEX line_forward_relay_jobs_one_active ON platform_private.line_forward_booking_relay_jobs USING btree (tenant_id) WHERE (status = ANY (ARRAY['submitting'::text, 'running'::text]));

CREATE INDEX line_forward_relay_jobs_pending ON platform_private.line_forward_booking_relay_jobs USING btree (tenant_id, created_at, id) WHERE (status = ANY (ARRAY['queued'::text, 'submitting'::text, 'running'::text]));

CREATE UNIQUE INDEX line_forward_relay_jobs_provider_task ON platform_private.line_forward_booking_relay_jobs USING btree (provider_task_id) WHERE (provider_task_id IS NOT NULL);

CREATE INDEX line_forward_relay_jobs_recent_terminal ON platform_private.line_forward_booking_relay_jobs USING btree (updated_at DESC, id DESC) WHERE (status = ANY (ARRAY['sent'::text, 'review'::text]));

CREATE INDEX line_forward_relay_jobs_report_order ON platform_private.line_forward_booking_relay_jobs USING btree (tenant_id, created_at DESC, id DESC);

CREATE INDEX line_forward_relay_retracted_originals ON platform_private.line_forward_booking_relay_jobs USING btree (updated_at) WHERE ((event_kind = 'created'::text) AND (status = 'cancelled'::text) AND (failure_reason = 'booking_cancelled'::text));

CREATE INDEX line_forward_relay_shared_queue_order ON platform_private.line_forward_booking_relay_jobs USING btree (created_at, id) INCLUDE (tenant_id) WHERE (status = 'queued'::text);

CREATE INDEX line_forward_relay_stop_reviews ON platform_private.line_forward_booking_relay_jobs USING btree (id) WHERE stop_review_pending;

CREATE UNIQUE INDEX line_forward_reply_reference_unique ON platform_private.line_forward_dispatch_events USING btree (reply_reference) WHERE (reply_reference IS NOT NULL);

CREATE INDEX line_forward_review_origin_lease ON platform_private.line_forward_booking_relay_jobs USING btree (review_lease) WHERE ((review_lease IS NOT NULL) AND (status = 'review'::text));

CREATE INDEX line_forward_sent_rooms_by_booking ON platform_private.line_forward_booking_relay_jobs USING btree (tenant_id, booking_id, event_kind, chat_name) WHERE ((status = 'sent'::text) AND (chat_name IS NOT NULL) AND (NOT acceptance_only));

CREATE INDEX line_forward_sent_rooms_revision ON platform_private.line_forward_booking_relay_jobs USING btree (tenant_id, updated_at DESC, id DESC) WHERE ((status = 'sent'::text) AND (chat_name IS NOT NULL) AND (NOT acceptance_only));

ALTER TABLE ONLY platform_private.line_forward_booking_relay_jobs
    ADD CONSTRAINT line_forward_booking_relay_jobs_destination_id_fkey FOREIGN KEY (destination_id) REFERENCES platform_private.line_forward_destination_bindings(id);

ALTER TABLE ONLY platform_private.line_forward_booking_relay_jobs
    ADD CONSTRAINT line_forward_booking_relay_jobs_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES platform_private.line_forward_booking_relay_lanes(tenant_id) ON DELETE CASCADE;

ALTER TABLE ONLY platform_private.line_forward_booking_relay_lanes
    ADD CONSTRAINT line_forward_booking_relay_lanes_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES platform_private.tenants(id) ON DELETE CASCADE;

ALTER TABLE ONLY platform_private.line_forward_contact_grants
    ADD CONSTRAINT line_forward_contact_grants_destination_id_fkey FOREIGN KEY (destination_id) REFERENCES platform_private.line_forward_destination_bindings(id) ON DELETE CASCADE;

ALTER TABLE ONLY platform_private.line_forward_contact_grants
    ADD CONSTRAINT line_forward_contact_grants_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES platform_private.tenants(id) ON DELETE CASCADE;

ALTER TABLE ONLY platform_private.line_forward_destination_bindings
    ADD CONSTRAINT line_forward_destination_bindings_list_id_fkey FOREIGN KEY (list_id) REFERENCES platform_private.line_forward_destination_lists(id) ON DELETE CASCADE;

ALTER TABLE ONLY platform_private.line_forward_destination_lists
    ADD CONSTRAINT line_forward_destination_lists_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES platform_private.tenants(id) ON DELETE CASCADE;

ALTER TABLE ONLY platform_private.line_forward_dispatch_events
    ADD CONSTRAINT line_forward_dispatch_events_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES platform_private.line_forward_booking_relay_lanes(tenant_id) ON DELETE CASCADE;

ALTER TABLE ONLY platform_private.line_forward_force_room_settings
    ADD CONSTRAINT line_forward_force_room_settings_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES platform_private.tenants(id) ON DELETE CASCADE;

ALTER TABLE ONLY platform_private.line_forward_merchant_quota_changes
    ADD CONSTRAINT line_forward_merchant_quota_changes_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES platform_private.tenants(id) ON DELETE CASCADE;

ALTER TABLE ONLY platform_private.line_forward_merchant_quotas
    ADD CONSTRAINT line_forward_merchant_quotas_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES platform_private.tenants(id) ON DELETE CASCADE;

ALTER TABLE ONLY platform_private.line_forward_route_modes
    ADD CONSTRAINT line_forward_route_modes_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES platform_private.tenants(id) ON DELETE CASCADE;

ALTER TABLE platform_private.line_forward_booking_relay_jobs ENABLE ROW LEVEL SECURITY;

ALTER TABLE platform_private.line_forward_booking_relay_lanes ENABLE ROW LEVEL SECURITY;

ALTER TABLE platform_private.line_forward_contact_grants ENABLE ROW LEVEL SECURITY;

ALTER TABLE platform_private.line_forward_destination_bindings ENABLE ROW LEVEL SECURITY;

ALTER TABLE platform_private.line_forward_destination_lists ENABLE ROW LEVEL SECURITY;

ALTER TABLE platform_private.line_forward_device_webhook_receipts ENABLE ROW LEVEL SECURITY;

ALTER TABLE platform_private.line_forward_dispatch_events ENABLE ROW LEVEL SECURITY;

ALTER TABLE platform_private.line_forward_force_room_settings ENABLE ROW LEVEL SECURITY;

ALTER TABLE platform_private.line_forward_merchant_quota_changes ENABLE ROW LEVEL SECURITY;

ALTER TABLE platform_private.line_forward_merchant_quotas ENABLE ROW LEVEL SECURITY;

ALTER TABLE platform_private.line_forward_device_cycle ENABLE ROW LEVEL SECURITY;

ALTER TABLE platform_private.line_forward_route_modes ENABLE ROW LEVEL SECURITY;

INSERT INTO platform_private.line_forward_device_cycle(singleton) VALUES (true);

CREATE FUNCTION platform_private.line_forward_relay_acquire(p_tenant uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
 owners uuid[];
 owner_phase text;
 result uuid;
 target platform_private.line_forward_booking_relay_lanes%rowtype;
begin
 perform pg_catalog.pg_advisory_xact_lock(1936588913, 1);
 if exists(select 1 from platform_private.line_forward_booking_relay_lanes where lease_until>clock_timestamp())
  or exists(select 1 from platform_private.line_forward_booking_relay_jobs
   where tenant_id<>p_tenant and status in ('submitting','running')) then return null;end if;
 select * into target from platform_private.line_forward_booking_relay_lanes where tenant_id=p_tenant and (
  enabled or phase<>'off' or exists(select 1 from platform_private.line_forward_booking_relay_jobs
   where tenant_id=p_tenant and status in ('submitting','running'))) for update;
 if not found then return null;end if;
 select array(select tenant_id from platform_private.line_forward_booking_relay_lanes where phase<>'off' limit 2) into owners;
 if cardinality(owners)>1 then return null;end if;
 if owners[1] is not null and owners[1]<>p_tenant then
  select phase into owner_phase from platform_private.line_forward_booking_relay_lanes where tenant_id=owners[1];
  if owner_phase<>'owned' or not target.enabled or (not exists(
   select 1 from platform_private.line_forward_booking_relay_jobs j where j.tenant_id=p_tenant and j.status='queued' and platform_private.line_forward_queue_disposition(j) is null
  )) then return null;end if;
  update platform_private.line_forward_booking_relay_lanes set phase='off',lease_id=null,lease_until=null,idle_since=null
   where tenant_id=owners[1];
  target.phase:='owned';
 end if;
 update platform_private.line_forward_booking_relay_lanes set phase=target.phase,
  lease_id=gen_random_uuid(),lease_until=clock_timestamp()+interval '45 seconds'
 where tenant_id=p_tenant returning lease_id into result;
 return result;
end $function$;
REVOKE ALL ON FUNCTION platform_private.line_forward_relay_acquire(p_tenant uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION platform_private.line_forward_relay_claim(p_tenant uuid, p_lease uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
 oldest record;
 recent record;
 preferred uuid;
 claimed uuid;
 observed_at timestamptz:=clock_timestamp();
begin
 perform 1 from platform_private.line_forward_booking_relay_lanes
 where tenant_id=p_tenant and enabled and phase='owned'
   and lease_id=p_lease and lease_until>clock_timestamp() for update;
 if not found then return null;end if;
 if exists(select 1 from platform_private.line_forward_booking_relay_jobs j
   where j.tenant_id=p_tenant and j.status in ('submitting','running'))then return null;end if;

 select q.id,q.created_at into oldest from platform_private.line_forward_booking_relay_jobs q
  where q.tenant_id=p_tenant and q.status='queued'
   and platform_private.line_forward_queue_disposition(q) is null
  order by q.created_at,q.id limit 1;
 if not found then return null;end if;
 preferred:=oldest.id;
 select q.id into preferred from platform_private.line_forward_booking_relay_jobs q join platform_private.line_forward_warm_room() r
  on r.tenant_id=q.tenant_id and r.destination_id=q.destination_id and r.route_epoch=q.route_epoch
 where q.tenant_id=p_tenant and q.status='queued' and platform_private.line_forward_queue_disposition(q) is null order by q.created_at,q.id limit 1;
 if preferred is not null then
  preferred:=platform_private.line_forward_force_room_priority(p_tenant,preferred);
 update platform_private.line_forward_booking_relay_jobs j set status='submitting',updated_at=clock_timestamp(),preflight_lease=case when not j.acceptance_only and j.preflight_deferred_at is null then p_lease end
  where j.id=preferred and j.tenant_id=p_tenant and j.status='queued' and platform_private.line_forward_queue_disposition(j) is null returning j.id into claimed;
  return claimed;
 end if;
 preferred:=oldest.id;

 -- Retain the old receipt hint only for a lane already in flight at migration.
 -- Once a cycle exists, an invalid/moved room must fall back to FIFO rather
 -- than reusing an older ordinary receipt after a later reply moved it.
 if oldest.created_at>observed_at-interval '4 minutes' and not exists(
   select 1 from platform_private.line_forward_device_cycle where phone_cycle is not null) then
  select j.tenant_id,j.status,j.provider_task_id is not null as has_task,
   j.destination_id,j.route_mode,j.route_epoch,j.updated_at into recent from platform_private.line_forward_booking_relay_jobs j
   where j.status in ('sent','review') and j.updated_at>=observed_at-interval '45 seconds'
   order by j.updated_at desc,j.id desc limit 1;
  if found and recent.tenant_id=p_tenant and recent.status='sent'
   and recent.has_task and recent.destination_id is not null
   and recent.route_mode='dedicated' and recent.route_epoch is not null then
   select q.id into preferred from platform_private.line_forward_booking_relay_jobs q
    where q.tenant_id=p_tenant and q.status='queued'
     and q.destination_id=recent.destination_id and q.route_epoch=recent.route_epoch
     and q.route_mode='dedicated' and q.created_at<=recent.updated_at
     and platform_private.line_forward_queue_disposition(q) is null
    order by q.created_at,q.id limit 1;
   preferred:=coalesce(preferred,oldest.id);
  end if;
 end if;

 preferred:=platform_private.line_forward_force_room_priority(p_tenant,preferred);
 update platform_private.line_forward_booking_relay_jobs j
 set status='submitting',updated_at=clock_timestamp(),preflight_lease=case when not j.acceptance_only and j.preflight_deferred_at is null then p_lease end
 where j.id=preferred and j.tenant_id=p_tenant and j.status='queued'
  and platform_private.line_forward_queue_disposition(j) is null
 returning j.id into claimed;
 return claimed;
end $function$;
REVOKE ALL ON FUNCTION platform_private.line_forward_relay_claim(p_tenant uuid, p_lease uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION platform_private.line_forward_relay_reserve_stop(p_tenant uuid, p_lease uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare lane platform_private.line_forward_booking_relay_lanes;
begin
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 select * into lane from platform_private.line_forward_booking_relay_lanes
 where tenant_id=p_tenant and phase='owned' and lease_id=p_lease and lease_until>clock_timestamp() for update;
 if not found or not platform_private.line_forward_relay_stop_due(lane) then return false;end if;
 if platform_private.line_forward_relay_stop_blocked() then return false;end if;

 if exists(select 1 from platform_private.line_forward_device_cycle where singleton and phone_cycle is not null and not cycle_managed) then
  update platform_private.line_forward_booking_relay_lanes set phase='off',idle_since=null where tenant_id=p_tenant;
  return false;
 end if;
 update platform_private.line_forward_booking_relay_lanes set phase='stopping' where tenant_id=p_tenant;
 return true;
end $function$;
REVOKE ALL ON FUNCTION platform_private.line_forward_relay_reserve_stop(p_tenant uuid, p_lease uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION platform_private.line_forward_relay_reserve_start(p_tenant uuid, p_lease uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
 perform 1 from platform_private.line_forward_booking_relay_lanes
 where tenant_id=p_tenant and enabled and phase='off' and lease_id=p_lease
  and lease_until>clock_timestamp() for update;
 if not found then return false;end if;
 if not exists(select 1 from platform_private.line_forward_booking_relay_jobs j
  where j.tenant_id=p_tenant and j.status='queued' and platform_private.line_forward_queue_disposition(j) is null) then return false;end if;
 update platform_private.line_forward_booking_relay_lanes
 set phase='starting',idle_since=null where tenant_id=p_tenant;
 return true;
end $function$;
REVOKE ALL ON FUNCTION platform_private.line_forward_relay_reserve_start(p_tenant uuid, p_lease uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION platform_private.line_forward_relay_mark_idle(p_tenant uuid, p_lease uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
 perform 1 from platform_private.line_forward_booking_relay_lanes
 where tenant_id=p_tenant and phase='owned' and lease_id=p_lease
  and lease_until>clock_timestamp() for update;
 if not found then return false;end if;
 if exists(select 1 from platform_private.line_forward_booking_relay_jobs j
  where j.tenant_id=p_tenant and (j.status in ('submitting','running') or (j.status='queued' and platform_private.line_forward_queue_disposition(j) is null))) then return false;end if;
 update platform_private.line_forward_booking_relay_lanes
 set idle_since=coalesce(idle_since,clock_timestamp()) where tenant_id=p_tenant;
 return true;
end $function$;
REVOKE ALL ON FUNCTION platform_private.line_forward_relay_mark_idle(p_tenant uuid, p_lease uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION platform_private.line_forward_relay_reconcile_device(p_tenant uuid, p_lease uuid, p_observed text)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare changed boolean;
begin
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 update platform_private.line_forward_booking_relay_lanes
 set phase=case when p_observed='ready' then 'owned' else 'off' end,idle_since=null
 where tenant_id=p_tenant and lease_id=p_lease and lease_until>clock_timestamp()
 and ((phase='starting' and p_observed='ready') or
      (phase in ('stopping','owned') and p_observed='stopped'));
 changed:=found;
 if changed and p_observed='stopped' then
  update platform_private.line_forward_device_cycle set phone_cycle=null,cycle_started_at=null,cycle_managed=false,cycle_tenant=null where singleton;
 end if;
 return changed;
end $function$;
REVOKE ALL ON FUNCTION platform_private.line_forward_relay_reconcile_device(p_tenant uuid, p_lease uuid, p_observed text) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.mobilerun_relay_worker(p_tenant uuid, p_action text, p_lease uuid DEFAULT NULL::uuid, p_job uuid DEFAULT NULL::uuid, p_value text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
 lane platform_private.line_forward_booking_relay_lanes%rowtype;
 active platform_private.line_forward_booking_relay_jobs%rowtype;
 matched boolean;
 queued integer;
 new_id uuid;
 phase_reserved timestamptz;
 phase_observed timestamptz;
 observed_phase text;
begin
 if p_tenant is null then return null;end if;
 if p_action='acquire' then return to_jsonb(platform_private.line_forward_relay_acquire(p_tenant));end if;
 if p_lease is null then return null;end if;
 if p_action='finish' then
  if p_value not in ('sent','review','cancelled') then return to_jsonb(false);end if;
  return to_jsonb(public.mobilerun_relay_record_outcome(p_tenant,p_lease,p_job,p_value,
   case p_value when 'review' then 'uncertain' when 'cancelled' then 'route_revoked' else null end));
 end if;
 if p_action='reconcile_start' then
   if p_value='ready' then return to_jsonb(platform_private.line_forward_relay_reconcile_start(p_tenant,p_lease));end if;
   if p_value is distinct from 'ready_observed' then return null;end if;
   -- Same global-before-row lock order as the original startup reconciliation.
   perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
   select phase_changed_at into phase_reserved from platform_private.line_forward_booking_relay_lanes
    where tenant_id=p_tenant and phase='starting' and lease_id=p_lease and lease_until>clock_timestamp() for update;
   if not found then return null;end if;
   observed_phase:=platform_private.line_forward_relay_reconcile_start(p_tenant,p_lease);
   if observed_phase is null then return null;end if;
   select phase_changed_at into phase_observed from platform_private.line_forward_booking_relay_lanes where tenant_id=p_tenant;
   return jsonb_strip_nulls(jsonb_build_object('phase',observed_phase,'phaseElapsedMs',
    case when isfinite(phase_reserved) and isfinite(phase_observed) and phase_observed>=phase_reserved
      then floor(extract(epoch from phase_observed-phase_reserved)*1000)::bigint end));
 end if;
 if p_action='reserve_stop' then
   return to_jsonb(platform_private.line_forward_relay_reserve_stop(p_tenant,p_lease));
 end if;
 if p_action='reconcile' then perform pg_catalog.pg_advisory_xact_lock(1936588913,1);end if;
 select * into lane from platform_private.line_forward_booking_relay_lanes
 where tenant_id=p_tenant and lease_id=p_lease and lease_until>clock_timestamp() for update;
 if not found then return null;end if;
 case p_action
 when 'snapshot' then
   select count(*)::int into queued from platform_private.line_forward_booking_relay_jobs j
   where j.tenant_id=p_tenant and j.status='queued' and platform_private.line_forward_queue_disposition(j) is null;
   select * into active from platform_private.line_forward_booking_relay_jobs
   where tenant_id=p_tenant and status in ('submitting','running');
   return jsonb_build_object('externalReadyOwner',exists(select 1 from platform_private.line_forward_device_cycle where singleton and phone_cycle is not null and not cycle_managed),'phase',lane.phase,'enabled',lane.enabled,'queued',queued,
    'idleGraceElapsed',platform_private.line_forward_relay_stop_due(lane),
    'active',case when active.id is not null then jsonb_build_object('id',active.id,'state',active.status,
     'destination',active.chat_name,
     'taskId',active.provider_task_id,'expired',active.updated_at<clock_timestamp()-interval '3 minutes',
     'checkDue',active.webhook_seen or active.updated_at<clock_timestamp()-interval '3 minutes') end);
 when 'resume' then
   return to_jsonb(platform_private.line_forward_relay_reserve_start(p_tenant,p_lease));
 when 'claim' then
   new_id:=platform_private.line_forward_relay_claim(p_tenant,p_lease);
   select * into active from platform_private.line_forward_booking_relay_jobs where id=new_id and tenant_id=p_tenant;
   if not found then return null;end if;
   return jsonb_build_object('id',active.id,'bookingId',active.booking_id,'bookingVersion',active.booking_version,'eventKind',active.event_kind,
    'destination',active.chat_name,
    'queueElapsedMs',case when active.updated_at>=active.created_at then
     floor(extract(epoch from active.updated_at-active.created_at)*1000)::bigint end);
 when 'defer_unposted' then
   -- The worker has already locked the lane. Take the exact row before
   -- reading the clock. A competing update must never extend the lease.
   perform 1 from platform_private.line_forward_booking_relay_jobs j
    where j.tenant_id=p_tenant and j.id=p_job and j.preflight_lease=p_lease
     and j.status='submitting' for update skip locked;
   if not found or not lane.enabled or lane.phase<>'owned' or lane.lease_id is distinct from p_lease
      or lane.lease_until<=clock_timestamp() then return 'false'::jsonb;end if;
   update platform_private.line_forward_booking_relay_jobs j
    set status='queued',preflight_lease=null,preflight_deferred_at=clock_timestamp(),updated_at=clock_timestamp()
    where j.tenant_id=p_tenant and j.id=p_job and j.preflight_lease=p_lease
      and j.status='submitting' and j.preflight_deferred_at is null and j.chat_name=p_value
      and j.provider_task_id is null and not j.webhook_seen and j.failure_reason is null
      and platform_private.line_forward_pair_route_current(j)
      and platform_private.line_forward_queue_disposition(j) is null
      and lane.lease_until>clock_timestamp();
   matched:=found;
   -- Roll back even if an eligibility check or trigger stalled after the
   -- earlier clock check. A timeout keeps the original claim reviewable.
   if matched and lane.lease_until<=clock_timestamp() then
     raise exception 'RELAY_PREFLIGHT_LEASE_EXPIRED';
   end if;
 when 'record_task' then
   update platform_private.line_forward_booking_relay_jobs set status='running',provider_task_id=p_value,preflight_lease=null,updated_at=clock_timestamp()
   where tenant_id=p_tenant and id=p_job and status='submitting' and p_value ~ '^[a-zA-Z0-9-]{1,100}$';
   matched:=found;
 when 'finish' then
   update platform_private.line_forward_booking_relay_jobs set status=p_value,updated_at=clock_timestamp()
   where tenant_id=p_tenant and id=p_job and ((status='running' and p_value in ('sent','review')) or
      (status='submitting' and p_value in ('review','cancelled')));
   matched:=found;
 when 'mark_idle' then
   return to_jsonb(platform_private.line_forward_relay_mark_idle(p_tenant,p_lease));
 when 'reconcile' then
   if p_value='stopped_observed' then
    matched:=platform_private.line_forward_relay_reconcile_device(p_tenant,p_lease,'stopped');
    if not matched then return jsonb_build_object('changed',false);end if;
    select phase_changed_at into phase_observed from platform_private.line_forward_booking_relay_lanes where tenant_id=p_tenant;
    -- Unexpectedly stopped owned devices have no stop reservation to time.
    return jsonb_strip_nulls(jsonb_build_object('changed',true,'phaseElapsedMs',
     case when lane.phase='stopping' and isfinite(lane.phase_changed_at) and isfinite(phase_observed)
       and phase_observed>=lane.phase_changed_at
       then floor(extract(epoch from phase_observed-lane.phase_changed_at)*1000)::bigint end));
   end if;
   return to_jsonb(platform_private.line_forward_relay_reconcile_device(p_tenant,p_lease,p_value));
 when 'release' then
   update platform_private.line_forward_booking_relay_lanes set lease_id=null,lease_until=null where tenant_id=p_tenant;
   matched:=found;
 else
   return null;
 end case;
 return to_jsonb(matched);
end $function$;
REVOKE ALL ON FUNCTION public.mobilerun_relay_worker(p_tenant uuid, p_action text, p_lease uuid, p_job uuid, p_value text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mobilerun_relay_worker(p_tenant uuid, p_action text, p_lease uuid, p_job uuid, p_value text) TO service_role;

CREATE FUNCTION platform_private.line_forward_relay_member_create()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
 lane_tenant uuid;
 booking_version timestamptz;
 kind text;
 allowed_status text[];
 payload jsonb;
begin
 if new.result<>'success' or new.target_type<>'booking'
  or new.target_id !~ '^[0-9a-f-]{36}$' then return new;end if;
 case
  when new.actor_role='member' and new.action in ('BOOKING_REQUESTED','BOOKING_GROUP_REQUESTED') then
   kind:='created'; allowed_status:=array['pending','confirmed'];

  when new.actor_role='member' and new.action='BOOKING_CANCELLED_DIRECT' then
   kind:='cancelled'; allowed_status:=array['cancelled'];
  else return new;
 end case;
 if tg_table_name<>'booking_audit_events' then return new;end if;
 lane_tenant:=platform_private.line_forward_relay_event_tenant(tg_table_schema);
 if lane_tenant is null then return new;end if;
 if exists(select 1 from platform_private.line_forward_booking_relay_jobs
   where tenant_id=lane_tenant and booking_id=new.target_id::uuid and event_kind=kind) then return new;end if;
 execute format($query$
 select b.updated_at,jsonb_build_object(
  'bookingDate',to_char(b.start_at,'YYYY-MM-DD'),'startTime',to_char(b.start_at,'HH24:MI'),
  'partySize',b.party_size,'participants',coalesce((
    select jsonb_agg(jsonb_build_object('position',p.position,'gender',p.gender,
      'technicianName',coalesce(t.name,case
  when p.technician_id is null and p.gender='female' and exists (
   select 1 from %1$I.booking_participant_items si
   join %1$I.booking_services ss on ss.id=si.service_id
   where si.participant_id=p.id and ss.female_requires_female_technician is true
    and si.service_id<>'00000000-0000-4000-8000-000000000010'::uuid
  ) then '現場安排女技師' else '現場安排' end),'items',(
       select jsonb_agg(jsonb_build_object('serviceTitle',i.service_title,'quantity',i.quantity) order by i.created_at,i.id)
       from %1$I.booking_participant_items i where i.participant_id=p.id)) order by p.position)
    from %1$I.booking_participants p left join %1$I.booking_technicians t on t.id=p.technician_id
    where p.booking_id=b.id
   ),case when b.party_size=1 then jsonb_build_array(jsonb_build_object('position',1,'gender',case (case when b.service_recipient_member_id is not null then recipient.salutation else coalesce(nullif(b.contact_salutation,''),m.salutation) end) when 'mr' then 'male' when 'ms' then 'female' else '' end,
      'technicianName',coalesce(bt.name,case
  when b.technician_id is null and (case when b.service_recipient_member_id is not null then recipient.salutation else coalesce(nullif(b.contact_salutation,''),m.salutation) end)='ms' and exists (
   select 1 from %1$I.booking_items si
   join %1$I.booking_services ss on ss.id=si.service_id
   where si.booking_id=b.id and ss.female_requires_female_technician is true
    and si.service_id<>'00000000-0000-4000-8000-000000000010'::uuid
  ) then '現場安排女技師' else '現場安排' end),'items',(
       select jsonb_agg(jsonb_build_object('serviceTitle',i.service_title,'quantity',i.quantity) order by i.created_at,i.id)
       from %1$I.booking_items i where i.booking_id=b.id))) end))
 from %1$I.bookings b
 left join %1$I.booking_technicians bt on bt.id=b.technician_id
 left join %1$I.members m on m.id=b.member_id
 left join %1$I.members recipient on recipient.id=b.service_recipient_member_id
 where b.id=$1 and b.contact_source='member'
  and b.status=any($2)
 $query$,tg_table_schema) into booking_version,payload using new.target_id::uuid,allowed_status;

 if payload is not null then
  perform platform_private.line_forward_relay_enqueue_snapshot(lane_tenant,new.target_id::uuid,booking_version,kind,payload,false);
 end if;
 return new;
exception when others then
 raise warning 'Mobilerun relay enqueue failed (%).',sqlstate;
 return new;
end $function$;
REVOKE ALL ON FUNCTION platform_private.line_forward_relay_member_create() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION platform_private.line_forward_relay_tick_when_needed()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare worker_secret text;
begin
 if not exists(select 1 from platform_private.line_forward_booking_relay_lanes where enabled or phase<>'off') then return;end if;
 perform platform_private.line_forward_cleanup_queued();
 if public.mobilerun_relay_next_tenant() is null then return;end if;
 select decrypted_secret into worker_secret from vault.decrypted_secrets where name='line_forward_worker_secret';
 if worker_secret is null then return;end if;
 perform net.http_post(
  url:='https://dbuquirnaskrwcamdxki.supabase.co/functions/v1/line-booking-forwarder',
  body:='{}'::jsonb,
  headers:=jsonb_build_object('content-type','application/json','x-relay-worker',worker_secret),
  timeout_milliseconds:=35000
 );
end $function$;
REVOKE ALL ON FUNCTION platform_private.line_forward_relay_tick_when_needed() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION platform_private.line_forward_relay_clear_event_payload()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
 if new.status in ('sent','review','cancelled') then new.event_payload:=null;end if;
 return new;
end $function$;
REVOKE ALL ON FUNCTION platform_private.line_forward_relay_clear_event_payload() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION platform_private.line_forward_save_destination_list(p_tenant uuid, p_expected uuid, p_names text[])
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare list platform_private.line_forward_destination_lists%rowtype; next_revision uuid;
begin
 if p_names is null or coalesce(array_ndims(p_names),1)<>1 or cardinality(p_names)>20
   or exists(select 1 from unnest(p_names) n
      where n is null or char_length(n) not between 1 and 120 or n<>btrim(n)
        or n ~ '^[[:space:]]|[[:space:]]$|[[:cntrl:]]'
        or translate(n,U&'\2028\2029\202A\202B\202C\202D\202E\2066\2067\2068\2069','')<>n)
   or (select count(distinct n collate "C") from unnest(p_names) n)<>cardinality(p_names) then
  raise exception 'RELAY_DESTINATIONS_INVALID';
 end if;

 insert into platform_private.line_forward_destination_lists(tenant_id) values(p_tenant)
 on conflict(tenant_id) do nothing;
 select * into strict list from platform_private.line_forward_destination_lists
 where tenant_id is not distinct from p_tenant for update;
 if list.revision is distinct from p_expected then raise exception 'RELAY_CONFIG_CONFLICT';end if;

 -- A re-added exact name receives a new binding ID; it cannot inherit
 -- any earlier queued event. Keep IDs and order for unchanged audiences.
 update platform_private.line_forward_destination_bindings
 set active=false where list_id=list.id and active and not(chat_name=any(p_names));
 insert into platform_private.line_forward_destination_bindings(list_id,chat_name,position)
 select list.id, n.name, n.pos::smallint from unnest(p_names) with ordinality n(name,pos)
 on conflict(list_id,chat_name) where active do update set position=excluded.position
 where platform_private.line_forward_destination_bindings.position<>excluded.position;
 update platform_private.line_forward_destination_lists set revision=gen_random_uuid()
 where id=list.id returning revision into next_revision;
 return next_revision;
end $function$;
REVOKE ALL ON FUNCTION platform_private.line_forward_save_destination_list(p_tenant uuid, p_expected uuid, p_names text[]) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION platform_private.line_forward_save_route_mode(p_tenant uuid, p_expected uuid, p_mode text)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare existing platform_private.line_forward_route_modes%rowtype; next_epoch uuid;
begin
 if p_tenant is null or p_mode is null or p_mode not in ('off','dedicated','shared') then
  raise exception 'RELAY_ROUTE_INVALID';
 end if;
 insert into platform_private.line_forward_route_modes(tenant_id) values(p_tenant)
 on conflict(tenant_id) do nothing;
 select * into strict existing from platform_private.line_forward_route_modes
 where tenant_id=p_tenant for update;
 if existing.epoch is distinct from p_expected then raise exception 'RELAY_CONFIG_CONFLICT';end if;
 if existing.epoch is not null and existing.mode=p_mode then return existing.epoch;end if;
 update platform_private.line_forward_route_modes set mode=p_mode,epoch=gen_random_uuid()
 where tenant_id=p_tenant returning epoch into next_epoch;
 return next_epoch;
end $function$;
REVOKE ALL ON FUNCTION platform_private.line_forward_save_route_mode(p_tenant uuid, p_expected uuid, p_mode text) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION platform_private.line_forward_destination_targets(p_tenant uuid)
 RETURNS TABLE(destination_id uuid, chat_name text, route_epoch uuid, route_mode text)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 select d.id,d.chat_name,m.epoch,m.mode
 from platform_private.line_forward_route_modes m
 join platform_private.line_forward_destination_lists l
   on (m.mode='dedicated' and l.tenant_id=m.tenant_id)
   or (m.mode='shared' and l.tenant_id is null)
 join platform_private.line_forward_destination_bindings d on d.list_id=l.id and d.active
 where m.tenant_id=p_tenant and m.epoch is not null
 order by d.position,d.id
$function$;
REVOKE ALL ON FUNCTION platform_private.line_forward_destination_targets(p_tenant uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION platform_private.line_forward_destination_is_current(p_tenant uuid, p_epoch uuid, p_destination uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 select exists(select 1 from platform_private.line_forward_destination_targets(p_tenant) d
  where d.route_epoch=p_epoch and d.destination_id=p_destination)
$function$;
REVOKE ALL ON FUNCTION platform_private.line_forward_destination_is_current(p_tenant uuid, p_epoch uuid, p_destination uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION platform_private.line_forward_relay_enqueue_snapshot(p_tenant uuid, p_booking uuid, p_version timestamp with time zone, p_kind text, p_payload jsonb, p_acceptance boolean)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare configured boolean; v_count integer;
begin
 perform pg_catalog.pg_advisory_xact_lock(1936588913, 1);
 if p_kind is null or p_kind not in ('created','cancelled') or p_payload is null
  or jsonb_typeof(p_payload)<>'object' or p_acceptance is null then return false;end if;

 -- One lane lock fences enqueue/stop and prevents racing event duplicates.
 perform 1 from platform_private.line_forward_booking_relay_lanes
 where tenant_id=p_tenant and enabled for update;
 if not found then return false;end if;
 -- New cancellations are decided per original recipient, never per booking.
 if p_kind='cancelled' then
  insert into platform_private.line_forward_dispatch_events(tenant_id,booking_id,event_kind)
   values(p_tenant,p_booking,'cancelled') on conflict do nothing;
  if not found then return false;end if;
  update platform_private.line_forward_booking_relay_jobs
   set review_cancel_version=p_version
   where tenant_id=p_tenant and booking_id=p_booking and event_kind='created'
    and acceptance_only=p_acceptance and status='review' and review_terminal_status is not null
    and review_cancel_version is null;
  if not p_acceptance and platform_private.line_forward_arm_room_pairs(p_tenant,p_booking,p_version,p_payload)
  then return true;end if;
  update platform_private.line_forward_booking_relay_jobs
   set status='cancelled',failure_reason='booking_cancelled',event_payload=null,updated_at=clock_timestamp()
   where tenant_id=p_tenant and booking_id=p_booking and event_kind='created' and status='queued';
  v_count:=platform_private.line_forward_enqueue_delivered_cancellations(p_tenant,p_booking,p_version,p_payload,p_acceptance);
  -- A still-running original may have been dispatched just before the cancellation.
  -- Hold only the cancellation facts until that provider outcome is proven.
  if exists(select 1 from platform_private.line_forward_booking_relay_jobs
    where tenant_id=p_tenant and booking_id=p_booking and event_kind='created'
      and acceptance_only=p_acceptance and status in ('submitting','running')) then
    update platform_private.line_forward_dispatch_events
    set deferred_cancel=jsonb_build_object('version',p_version,'payload',p_payload,'acceptance',p_acceptance)
    where tenant_id=p_tenant and booking_id=p_booking and event_kind='cancelled';
  end if;
  return v_count>0;
 end if;
 if exists(select 1 from platform_private.line_forward_dispatch_events where tenant_id=p_tenant and booking_id=p_booking and event_kind='cancelled') then return false;end if;
 select exists(select 1 from platform_private.line_forward_route_modes where tenant_id=p_tenant) into configured;
 if not configured or p_acceptance then return false;end if;
 if exists(select 1 from platform_private.line_forward_booking_relay_jobs
  where tenant_id=p_tenant and booking_id=p_booking and event_kind=p_kind) then return false;end if;
 insert into platform_private.line_forward_dispatch_events(tenant_id,booking_id,event_kind)
 values(p_tenant,p_booking,p_kind) on conflict do nothing;
 if not found then return false;end if;

  insert into platform_private.line_forward_booking_relay_jobs(tenant_id,booking_id,booking_version,event_kind,
   event_payload,destination_id,chat_name,route_epoch,route_mode)
  select p_tenant,p_booking,p_version,p_kind,p_payload,d.destination_id,d.chat_name,d.route_epoch,d.route_mode
  from platform_private.line_forward_destination_targets(p_tenant) d where d.route_mode='dedicated';
 get diagnostics v_count=row_count;
 if v_count>0 then
  update platform_private.line_forward_booking_relay_lanes set idle_since=null where tenant_id=p_tenant;
 end if;
 return v_count>0;
end $function$;
REVOKE ALL ON FUNCTION platform_private.line_forward_relay_enqueue_snapshot(p_tenant uuid, p_booking uuid, p_version timestamp with time zone, p_kind text, p_payload jsonb, p_acceptance boolean) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.mobilerun_relay_authorize_destination(p_tenant uuid, p_lease uuid, p_job uuid, p_chat text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare job platform_private.line_forward_booking_relay_jobs%rowtype;
begin
 if p_tenant is null then return false;end if;
 select j.* into job from platform_private.line_forward_booking_relay_jobs j
 join platform_private.line_forward_booking_relay_lanes l using(tenant_id)
 where j.tenant_id=p_tenant and j.id=p_job and j.status='submitting'
 and l.enabled and l.phase='owned' and l.lease_id=p_lease and l.lease_until>clock_timestamp();
 if not found or p_chat is distinct from job.chat_name then return false;end if;
 -- A cancellation observed before the final provider checkpoint revokes the
 -- claimed creation, but never invents a provider result for an in-flight task.
 if platform_private.line_forward_booking_live_disposition(job) is not null then return false;end if;
 if (
  job.destination_id is null or job.route_mode is distinct from 'dedicated' or not exists (
   select 1 from platform_private.tenants t where t.id=p_tenant
   and t.runtime_schema='business_'||replace(p_tenant::text,'-','')
   and platform_private.line_forward_relay_event_tenant(t.runtime_schema::name)=p_tenant
  )
 ) then return false;end if;
 return job.event_payload is not null and not job.acceptance_only
  and platform_private.line_forward_destination_is_current(p_tenant,job.route_epoch,job.destination_id);
end $function$;
REVOKE ALL ON FUNCTION public.mobilerun_relay_authorize_destination(p_tenant uuid, p_lease uuid, p_job uuid, p_chat text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mobilerun_relay_authorize_destination(p_tenant uuid, p_lease uuid, p_job uuid, p_chat text) TO service_role;

CREATE FUNCTION platform_private.line_forward_relay_claimed_payload(p_tenant uuid, p_lease uuid, p_job uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare job platform_private.line_forward_booking_relay_jobs%rowtype;
 facts jsonb;
 contact jsonb;
 shop text;
 booking_schema text;

begin
 if p_tenant is null then return null;end if;

 select * into job from platform_private.line_forward_booking_relay_jobs
 where tenant_id=p_tenant and id=p_job and status='submitting';
 if not found then return null;end if;
 if job.destination_id is null then

  return null;
 end if;
 if not public.mobilerun_relay_authorize_destination(p_tenant,p_lease,p_job,job.chat_name) then return null;end if;
 facts:=job.event_payload - 'contact' - 'name' - 'phone' - 'adminNote' - 'memberNote' - 'frontdeskContact' - 'frontdeskBusiness';
 if job.route_mode is distinct from 'dedicated' or not platform_private.line_forward_current_contact_grant(
  p_tenant,job.destination_id,job.route_epoch,job.booking_id,job.created_at) then

  return null;
 end if;
 -- Match frontdesk: prefer reservation contact; only member contact may fall back to
 -- the same-shop booking owner. Never use the service recipient or global profile.
 select t.runtime_schema,t.name into booking_schema,shop from platform_private.tenants t
 where t.id=p_tenant and (
  (t.runtime_schema='business_'||replace(p_tenant::text,'-',''))
 );
 if not found then return null;end if;
 execute format($query$
 select jsonb_build_object('name',resolved.surname ||
  case resolved.salutation when 'mr' then '先生' when 'ms' then '小姐' else '' end,
  'phone',resolved.phone)
 from %1$I.bookings b
 left join %1$I.members m on m.id=b.member_id
 cross join lateral (
  select coalesce(nullif(btrim(b.contact_surname),''),btrim(m.surname)) as surname,
   coalesce(nullif(btrim(b.contact_salutation),''),m.salutation) as salutation,
   coalesce(nullif(btrim(b.contact_phone),''),btrim(m.phone)) as phone
 ) resolved
 where b.id=$1 and b.contact_source='member'
 and char_length(resolved.surname) between 1 and 40 and resolved.surname !~ '[[:cntrl:]]'
 and resolved.phone ~ '^[+0-9][0-9 ()-]{6,19}$'
 $query$,booking_schema) into contact using job.booking_id;
 if contact is null then

  return null;
 end if;
 return facts||jsonb_build_object('contact',contact,'frontdeskContact',true,'frontdeskBusiness',shop);
end $function$;
REVOKE ALL ON FUNCTION platform_private.line_forward_relay_claimed_payload(p_tenant uuid, p_lease uuid, p_job uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.mobilerun_relay_record_outcome(p_tenant uuid, p_lease uuid, p_job uuid, p_status text, p_reason text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare updated platform_private.line_forward_booking_relay_jobs; pending jsonb;
begin
 if p_tenant is null then return false;end if;
 if p_status is null or not (
   (p_status='sent' and p_reason is null) or
   (p_status='cancelled' and coalesce(p_reason='route_revoked',false)) or
   (p_status='review' and coalesce(p_reason in ('chat_not_found','chat_ambiguous','login_required','uncertain'),false))
 ) then return false;end if;

 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 perform 1 from platform_private.line_forward_booking_relay_lanes
 where tenant_id=p_tenant and lease_id=p_lease and lease_until>clock_timestamp()
 and phase in ('owned','off') for update;
 if not found then return false;end if;
 update platform_private.line_forward_booking_relay_jobs j set status=p_status,
  failure_reason=case when p_status='cancelled' and platform_private.line_forward_booking_live_disposition(j)='booking_cancelled' then 'booking_cancelled' else p_reason end,
  updated_at=clock_timestamp()
 where tenant_id=p_tenant and id=p_job and
 ((status='running' and p_status in ('sent','review')) or
  (status='submitting' and (p_status='cancelled' or (p_status='review' and p_reason='uncertain'))))
 returning j.* into updated;
 if not found then return false;end if;
 if updated.event_kind='created' then
  select deferred_cancel into pending from platform_private.line_forward_dispatch_events
   where tenant_id=p_tenant and booking_id=updated.booking_id and event_kind='cancelled' for update;
  if pending is not null then
   if p_status='sent' then
    perform platform_private.line_forward_enqueue_delivered_cancellations(p_tenant,updated.booking_id,
      (pending->>'version')::timestamptz,pending->'payload',(pending->>'acceptance')::boolean);
   end if;
   if not exists(select 1 from platform_private.line_forward_booking_relay_jobs
    where tenant_id=p_tenant and booking_id=updated.booking_id and event_kind='created'
      and status in ('submitting','running')) then
    update platform_private.line_forward_dispatch_events set deferred_cancel=null
    where tenant_id=p_tenant and booking_id=updated.booking_id and event_kind='cancelled';
   end if;
  end if;
 end if;
 return true;
end $function$;
REVOKE ALL ON FUNCTION public.mobilerun_relay_record_outcome(p_tenant uuid, p_lease uuid, p_job uuid, p_status text, p_reason text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mobilerun_relay_record_outcome(p_tenant uuid, p_lease uuid, p_job uuid, p_status text, p_reason text) TO service_role;

CREATE FUNCTION platform_private.line_forward_require_platform_root(p_actor text)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
 if p_actor is null or p_actor !~ '^U[0-9a-f]{32}$' then raise exception 'PLATFORM_ADMIN_REQUIRED';end if;
 perform 1 from platform_private.super_admins s join public.admins a on a.id=s.admin_id
 where s.line_user_id=p_actor and a.line_user_id=p_actor and s.singleton is true and s.enabled is true
  and a.role='admin' and a.status='active' for share of s,a;
 if not found then raise exception 'PLATFORM_ADMIN_REQUIRED';end if;
end $function$;
REVOKE ALL ON FUNCTION platform_private.line_forward_require_platform_root(p_actor text) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.platform_mobilerun_route_settings(p_actor text, p_tenant uuid, p_action text, p_mode text, p_epoch uuid, p_revision uuid, p_names text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare current_mode text; current_epoch uuid; current_revision uuid; current_names jsonb; activation jsonb;
begin
 perform platform_private.line_forward_require_platform_root(p_actor);
 if p_tenant is null or p_mode='shared' then raise exception 'RELAY_ROUTE_INVALID';end if;
 if not exists(select 1 from platform_private.tenants t where t.id=p_tenant) then
  raise exception 'PLATFORM_TENANT_NOT_FOUND';
 end if;
 if p_action='save' then
  if p_names is null or (p_tenant is null and p_mode is not null) or (p_tenant is not null and p_mode is null) then
   raise exception 'RELAY_ROUTE_INVALID';
  end if;
  perform platform_private.line_forward_save_destination_list(p_tenant,p_revision,p_names);
  if p_tenant is not null then
   perform platform_private.line_forward_save_route_mode(p_tenant,p_epoch,p_mode);
  end if;
 elsif p_action is distinct from 'read' then
  raise exception 'RELAY_ROUTE_INVALID';
 end if;

 select l.revision,coalesce(jsonb_agg(d.chat_name order by d.position,d.id) filter(where d.id is not null),'[]'::jsonb)
 into current_revision,current_names from platform_private.line_forward_destination_lists l
 left join platform_private.line_forward_destination_bindings d on d.list_id=l.id and d.active
 where l.tenant_id is not distinct from p_tenant group by l.revision;
 if p_tenant is not null then
  select mode,epoch into current_mode,current_epoch from platform_private.line_forward_route_modes where tenant_id=p_tenant;
 end if;
 activation:=platform_private.line_forward_shop_activation_state(p_tenant);
 return jsonb_build_object('mode',case when p_tenant is not null then coalesce(current_mode,'off') end,
  'configured',current_epoch is not null,'epoch',current_epoch,'revision',current_revision,
  'names',coalesce(current_names,'[]'::jsonb),
  'testDispatchAvailable',activation->>'state' = 'active',
  'activation',activation);
end $function$;
REVOKE ALL ON FUNCTION public.platform_mobilerun_route_settings(p_actor text, p_tenant uuid, p_action text, p_mode text, p_epoch uuid, p_revision uuid, p_names text[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.platform_mobilerun_route_settings(p_actor text, p_tenant uuid, p_action text, p_mode text, p_epoch uuid, p_revision uuid, p_names text[]) TO service_role;

CREATE FUNCTION public.platform_mobilerun_route_reports(p_actor text, p_tenant uuid, p_chat text, p_before timestamp with time zone, p_before_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare results jsonb;
begin
 perform platform_private.line_forward_require_platform_root(p_actor);
 if p_tenant is null or not exists(select 1 from platform_private.tenants t where t.id=p_tenant) then
  raise exception 'PLATFORM_TENANT_NOT_FOUND';
 end if;
 if (p_before is null)<>(p_before_id is null) or
    (p_before is not null and not isfinite(p_before)) or
    (p_chat is not null and char_length(p_chat) not between 1 and 120) then
  raise exception 'RELAY_ROUTE_INVALID';
 end if;
 with page as materialized (
  select j.id,j.created_at,j.updated_at,j.booking_id,j.event_kind,j.status,j.failure_reason,
   j.chat_name as chat,j.route_mode,
   row_number() over (order by j.created_at desc,j.id desc) as pos
  from platform_private.line_forward_booking_relay_jobs j
  where j.tenant_id=p_tenant
   and (p_before is null or (j.created_at,j.id)<(p_before,p_before_id))
   and (p_chat is null or j.chat_name=p_chat)
  order by j.created_at desc,j.id desc limit 51
 ), progress as (
  select j.booking_id,j.event_kind,count(*) as total,
   count(*) filter(where j.status='sent') as sent,
   count(*) filter(where j.status in ('queued','submitting','running')) as pending
  from (select distinct booking_id,event_kind from page) selected
  join platform_private.line_forward_booking_relay_jobs j using(booking_id,event_kind)
  where j.tenant_id=p_tenant group by j.booking_id,j.event_kind
 )
 select jsonb_build_object('rows',coalesce(jsonb_agg(jsonb_build_object(
   'id',id,'createdAt',created_at,'updatedAt',updated_at,'bookingId',booking_id,
   'eventKind',event_kind,'status',status,'reason',failure_reason,'destination',chat,
   'mode',route_mode,'eventProgress',jsonb_build_object(
    'total',total,'sent',sent,'pending',pending,'complete',sent=total
   )) order by pos) filter(where pos<=50),'[]'::jsonb),
   'hasMore',count(*)>50) into results from page join progress using(booking_id,event_kind);
 return results;
end $function$;
REVOKE ALL ON FUNCTION public.platform_mobilerun_route_reports(p_actor text, p_tenant uuid, p_chat text, p_before timestamp with time zone, p_before_id uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.platform_mobilerun_route_reports(p_actor text, p_tenant uuid, p_chat text, p_before timestamp with time zone, p_before_id uuid) TO service_role;

CREATE FUNCTION platform_private.line_forward_current_contact_grant(p_tenant uuid, p_destination uuid, p_epoch uuid, p_booking uuid, p_created_at timestamp with time zone)
 RETURNS boolean
 LANGUAGE sql
 SET search_path TO ''
AS $function$
 select exists (
  select 1 from platform_private.line_forward_contact_grants g
  where g.tenant_id=p_tenant and g.destination_id=p_destination and g.route_epoch=p_epoch
  and (g.booking_id is null or g.booking_id=p_booking)
  and p_created_at>=g.granted_at and clock_timestamp()<g.expires_at
 )
$function$;
REVOKE ALL ON FUNCTION platform_private.line_forward_current_contact_grant(p_tenant uuid, p_destination uuid, p_epoch uuid, p_booking uuid, p_created_at timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.mobilerun_relay_authorize_dispatch(p_tenant uuid, p_lease uuid, p_job uuid, p_chat text, p_has_contact boolean)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare job platform_private.line_forward_booking_relay_jobs%rowtype;
begin
 if not public.mobilerun_relay_authorize_destination(p_tenant,p_lease,p_job,p_chat) then return false;end if;
 if p_has_contact is distinct from true then
  return false;
 end if;
 select * into job from platform_private.line_forward_booking_relay_jobs
 where tenant_id=p_tenant and id=p_job and status='submitting';
 if not found then return false;end if;
 if job.destination_id is null then
  return coalesce(public.mobilerun_relay_payload(p_tenant,p_lease,p_job) ? 'contact',false);
 end if;
 return job.route_mode='dedicated' and platform_private.line_forward_current_contact_grant(
  p_tenant,job.destination_id,job.route_epoch,job.booking_id,job.created_at);
end $function$;
REVOKE ALL ON FUNCTION public.mobilerun_relay_authorize_dispatch(p_tenant uuid, p_lease uuid, p_job uuid, p_chat text, p_has_contact boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mobilerun_relay_authorize_dispatch(p_tenant uuid, p_lease uuid, p_job uuid, p_chat text, p_has_contact boolean) TO service_role;

CREATE FUNCTION platform_private.line_forward_relay_event_tenant(p_source_schema name)
 RETURNS uuid
 LANGUAGE sql
 SET search_path TO ''
AS $function$
 select case when count(*)=1 then (array_agg(t.id))[1] end
 from platform_private.tenants t
 join platform_private.line_forward_booking_relay_lanes l on l.tenant_id=t.id and l.enabled
 where t.runtime_schema=p_source_schema::text and t.status='active'
 and ((
  ((to_jsonb(t)->>'starts_at')::timestamptz is null or (to_jsonb(t)->>'starts_at')::timestamptz<=statement_timestamp()) and (t.expires_at is null or t.expires_at>clock_timestamp()) and
  t.runtime_schema='business_'||replace(t.id::text,'-','') and exists (
   select 1 from platform_private.line_forward_destination_targets(t.id) d where d.route_mode='dedicated'
  )
 ))
$function$;
REVOKE ALL ON FUNCTION platform_private.line_forward_relay_event_tenant(p_source_schema name) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.mobilerun_relay_next_tenant()
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 return platform_private.line_forward_relay_next_tenant_normal();
end $function$;
REVOKE ALL ON FUNCTION public.mobilerun_relay_next_tenant() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.mobilerun_relay_webhook_wake_task(p_task text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
 if p_task is null or p_task !~ '^[a-zA-Z0-9-]{1,100}$' then return false;end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 update platform_private.line_forward_booking_relay_jobs
 set webhook_seen=true where provider_task_id=p_task and status='running' and not webhook_seen;
 return found;
end $function$;
REVOKE ALL ON FUNCTION public.mobilerun_relay_webhook_wake_task(p_task text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mobilerun_relay_webhook_wake_task(p_task text) TO service_role;

CREATE FUNCTION platform_private.line_forward_queue_disposition(job platform_private.line_forward_booking_relay_jobs)
 RETURNS text
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare reason text;
begin
 reason:=platform_private.line_forward_booking_live_disposition(job);
 if reason is not null then return reason;end if;

 if job.destination_id is null or job.route_mode is distinct from 'dedicated'
  or not exists(select 1 from platform_private.tenants t where t.id=job.tenant_id
   and t.runtime_schema='business_'||replace(job.tenant_id::text,'-','')
   and platform_private.line_forward_relay_event_tenant(t.runtime_schema::name)=job.tenant_id)
  or not platform_private.line_forward_destination_is_current(job.tenant_id,job.route_epoch,job.destination_id)
 then return 'route_revoked';end if;
 if not platform_private.line_forward_current_contact_grant(
  job.tenant_id,job.destination_id,job.route_epoch,job.booking_id,job.created_at
 ) then return 'contact_authorization_missing';end if;
 return null;
end
$function$;
REVOKE ALL ON FUNCTION platform_private.line_forward_queue_disposition(job platform_private.line_forward_booking_relay_jobs) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION platform_private.line_forward_cleanup_queued()
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 with classified as materialized (
  select j.id,platform_private.line_forward_queue_disposition(j) as reason
  from platform_private.line_forward_booking_relay_jobs j where j.status='queued'
 ), blocked as (
  select id,reason from classified where reason is not null limit 100
 )
 update platform_private.line_forward_booking_relay_jobs j
 set status=case when blocked.reason in ('route_revoked','booking_cancelled') then 'cancelled' else 'review' end,
  event_payload=case when blocked.reason='booking_cancelled' then null else j.event_payload end,
  failure_reason=blocked.reason,updated_at=clock_timestamp()
 from blocked where j.id=blocked.id and j.status='queued';
end
$function$;
REVOKE ALL ON FUNCTION platform_private.line_forward_cleanup_queued() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION platform_private.line_forward_shop_activation_state(p_tenant uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare enabled boolean; ready boolean; result text; shop platform_private.tenants%rowtype;
begin
 select coalesce((select l.enabled from platform_private.line_forward_booking_relay_lanes l where l.tenant_id=p_tenant),false) into enabled;
 select * into shop from platform_private.tenants where id=p_tenant;
 if not found or shop.status is distinct from 'active' or ((to_jsonb(shop)->>'starts_at')::timestamptz>statement_timestamp() or shop.expires_at<=clock_timestamp())
  or shop.runtime_schema is distinct from ('business_'||replace(p_tenant::text,'-',''))
 then result:='unavailable';
 elsif not exists(select 1 from platform_private.line_forward_destination_targets(p_tenant) d where d.route_mode='dedicated')
 then result:='route_required';
 else
  select coalesce(bool_and(exists(select 1 from platform_private.line_forward_contact_grants g
   where g.tenant_id=p_tenant and g.destination_id=d.destination_id and g.route_epoch=d.route_epoch
   and g.booking_id is null and g.granted_at<=clock_timestamp() and g.expires_at>clock_timestamp())),false)
  into ready from platform_private.line_forward_destination_targets(p_tenant) d where d.route_mode='dedicated';
  result:=case when not ready then 'authorization_required' when enabled then 'active' else 'inactive' end;
 end if;
 return jsonb_build_object('state',result,'enabled',enabled);
end $function$;
REVOKE ALL ON FUNCTION platform_private.line_forward_shop_activation_state(p_tenant uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION platform_private.line_forward_activate_shop_impl(p_actor text, p_tenant uuid, p_enabled boolean, p_expected_epoch uuid, p_expected_revision uuid, p_confirm_recipients boolean)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
 shop platform_private.tenants%rowtype;
 audit_rel regclass;
 room_count integer;
 all_authorized boolean;
begin
 perform platform_private.line_forward_require_platform_root(p_actor);
 if p_tenant is null or p_enabled is null
 then raise exception 'RELAY_UNSUPPORTED_SHOP';end if;
 select * into shop from platform_private.tenants where id=p_tenant;
 if not found then raise exception 'PLATFORM_TENANT_NOT_FOUND';end if;

 if not p_enabled then
  perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
  update platform_private.line_forward_booking_relay_lanes set enabled=false where tenant_id=p_tenant;
  -- A delayed retry using the formerly confirmed revision must not reopen a stopped shop.
  update platform_private.line_forward_destination_lists set revision=gen_random_uuid() where tenant_id=p_tenant;
  update platform_private.line_forward_booking_relay_jobs
   set status='cancelled',failure_reason='route_revoked',updated_at=clock_timestamp()
   where tenant_id=p_tenant and status='queued';
  return false;
 end if;
 if shop.status is distinct from 'active' or ((to_jsonb(shop)->>'starts_at')::timestamptz>statement_timestamp() or shop.expires_at<=clock_timestamp())
  or shop.runtime_schema is distinct from ('business_'||replace(p_tenant::text,'-',''))
 then raise exception 'RELAY_UNSUPPORTED_SHOP';end if;
 if p_expected_epoch is null or p_expected_revision is null then raise exception 'RELAY_ROUTE_CHANGED';end if;
 audit_rel:=to_regclass(format('%I.booking_audit_events',shop.runtime_schema));
 if audit_rel is null or not exists(select 1 from pg_catalog.pg_class c where c.oid=audit_rel and c.relkind='r')
 then raise exception 'RELAY_BOOKING_SCHEMA_NOT_READY';end if;
 -- Audit writes hold their table lock before the deferred enqueue lock.
 -- Keep the same ordering for activation and take no DDL locks on disable.
 execute format('lock table %I.booking_audit_events in share row exclusive mode',shop.runtime_schema);
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 perform 1 from platform_private.line_forward_destination_lists
 where tenant_id=p_tenant and revision=p_expected_revision for share;
 if not found then raise exception 'RELAY_ROUTE_CHANGED';end if;
 perform 1 from platform_private.line_forward_route_modes
 where tenant_id=p_tenant and mode='dedicated' and epoch=p_expected_epoch for share;
 if not found then raise exception 'RELAY_ROUTE_CHANGED';end if;
 -- The explicit opt-in is bound to the locked shop, list revision and epoch.
 -- Saving names alone never writes a grant or activates dispatch.
 if p_confirm_recipients is true then
  insert into platform_private.line_forward_contact_grants as prior
   (tenant_id,destination_id,route_epoch,granted_at,expires_at,confirmed_by,confirmed_revision)
  select p_tenant,d.destination_id,d.route_epoch,clock_timestamp(),'infinity',p_actor,p_expected_revision
  from platform_private.line_forward_destination_targets(p_tenant) d
  where d.route_mode='dedicated' and d.route_epoch=p_expected_epoch
  on conflict(tenant_id,destination_id,route_epoch) do update
  set booking_id=null,granted_at=excluded.granted_at,expires_at=excluded.expires_at,
      confirmed_by=excluded.confirmed_by,confirmed_revision=excluded.confirmed_revision
  where prior.booking_id is not null or prior.expires_at<=clock_timestamp();
 end if;
 select count(*)::int,coalesce(bool_and(exists(
  select 1 from platform_private.line_forward_contact_grants g
  where g.tenant_id=p_tenant and g.destination_id=d.destination_id and g.route_epoch=d.route_epoch
   and g.booking_id is null and g.granted_at<=clock_timestamp() and g.expires_at>clock_timestamp()
 )),false)
 into room_count,all_authorized
 from platform_private.line_forward_destination_targets(p_tenant) d
 where d.route_mode='dedicated' and d.route_epoch=p_expected_epoch;
 if room_count=0 or not all_authorized then raise exception 'RELAY_CONTACT_GRANTS_REQUIRED';end if;
 if not exists(select 1 from platform_private.tenants t where t.id=p_tenant
  and t.runtime_schema=shop.runtime_schema and t.status='active'
  and ((to_jsonb(t)->>'starts_at')::timestamptz is null or (to_jsonb(t)->>'starts_at')::timestamptz<=statement_timestamp()) and (t.expires_at is null or t.expires_at>clock_timestamp()))
 then raise exception 'RELAY_UNSUPPORTED_SHOP';end if;

 if not exists(select 1 from pg_catalog.pg_trigger where tgrelid=audit_rel and tgname='line_forward_relay_member_creation') then
  execute format('create constraint trigger line_forward_relay_member_creation after insert on %I.booking_audit_events deferrable initially deferred for each row execute function platform_private.line_forward_relay_member_create()',shop.runtime_schema);
 end if;
 if not exists(select 1 from pg_catalog.pg_trigger where tgrelid=audit_rel and tgname='line_forward_relay_member_creation'
  and tgfoid='platform_private.line_forward_relay_member_create()'::regprocedure
  and tgtype=5 and tgenabled in ('O','A') and tgdeferrable and tginitdeferred and tgconstraint<>0 and tgqual is null)
 then raise exception 'RELAY_BOOKING_TRIGGER_MISMATCH';end if;

 insert into platform_private.line_forward_booking_relay_lanes(tenant_id,enabled) values(p_tenant,true)
 on conflict(tenant_id) do update set enabled=true;
 return true;
end $function$;
REVOKE ALL ON FUNCTION platform_private.line_forward_activate_shop_impl(p_actor text, p_tenant uuid, p_enabled boolean, p_expected_epoch uuid, p_expected_revision uuid, p_confirm_recipients boolean) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.platform_mobilerun_activate_confirmed_shop(p_actor text, p_tenant uuid, p_expected_epoch uuid, p_expected_revision uuid, p_confirm_recipients boolean)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
 perform platform_private.line_forward_require_platform_root(p_actor);
 if p_confirm_recipients is distinct from true then raise exception 'RELAY_CONTACT_GRANTS_REQUIRED';end if;
 return platform_private.line_forward_activate_shop_impl(p_actor,p_tenant,true,p_expected_epoch,p_expected_revision,true);
end $function$;
REVOKE ALL ON FUNCTION public.platform_mobilerun_activate_confirmed_shop(p_actor text, p_tenant uuid, p_expected_epoch uuid, p_expected_revision uuid, p_confirm_recipients boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.platform_mobilerun_activate_confirmed_shop(p_actor text, p_tenant uuid, p_expected_epoch uuid, p_expected_revision uuid, p_confirm_recipients boolean) TO service_role;

CREATE FUNCTION public.platform_mobilerun_save_enabled_route(p_actor text, p_tenant uuid, p_epoch uuid, p_revision uuid, p_names text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
 shop platform_private.tenants%rowtype;
 saved jsonb;

 on_save boolean;
 audit_rel regclass;
begin
 perform platform_private.line_forward_require_platform_root(p_actor);
 if p_tenant is null or p_names is null then raise exception 'RELAY_ROUTE_INVALID';end if;
 on_save:=cardinality(p_names)>0;

 if on_save then
  select * into shop from platform_private.tenants t where t.id=p_tenant;
  if not found or shop.status is distinct from 'active' or ((to_jsonb(shop)->>'starts_at')::timestamptz>statement_timestamp() or shop.expires_at<=clock_timestamp())
   or shop.runtime_schema is distinct from ('business_'||replace(p_tenant::text,'-',''))
  then raise exception 'RELAY_UNSUPPORTED_SHOP';end if;
  audit_rel:=pg_catalog.to_regclass(pg_catalog.format('%I.booking_audit_events',shop.runtime_schema));
  if audit_rel is null or not exists(select 1 from pg_catalog.pg_class c where c.oid=audit_rel and c.relkind='r')
  then raise exception 'RELAY_BOOKING_SCHEMA_NOT_READY';end if;
  -- Preserve audit table -> relay mutex -> setting rows lock order.
  execute pg_catalog.format('lock table %I.booking_audit_events in share row exclusive mode',shop.runtime_schema);
 end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 saved:=public.platform_mobilerun_route_settings(p_actor,p_tenant,'save',
  case when on_save then 'dedicated' else 'off' end,p_epoch,p_revision,p_names);
 if on_save then
  if not public.platform_mobilerun_activate_confirmed_shop(
   p_actor,p_tenant,(saved->>'epoch')::uuid,(saved->>'revision')::uuid,true)
  then raise exception 'RELAY_ROUTE_CHANGED';end if;
 else
  perform platform_private.line_forward_activate_shop_impl(p_actor,p_tenant,false,null,null,false);
 end if;
 return public.platform_mobilerun_route_settings(p_actor,p_tenant,'read',null,null,null,null);
end $function$;
REVOKE ALL ON FUNCTION public.platform_mobilerun_save_enabled_route(p_actor text, p_tenant uuid, p_epoch uuid, p_revision uuid, p_names text[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.platform_mobilerun_save_enabled_route(p_actor text, p_tenant uuid, p_epoch uuid, p_revision uuid, p_names text[]) TO service_role;

CREATE FUNCTION public.platform_mobilerun_save_route_switch(p_actor text, p_tenant uuid, p_epoch uuid, p_revision uuid, p_names text[], p_enabled boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
 perform platform_private.line_forward_require_platform_root(p_actor);
 if p_tenant is null or p_names is null or p_enabled is null
  or (p_enabled and cardinality(p_names)=0) then raise exception 'RELAY_ROUTE_INVALID';end if;
 if p_enabled then
  -- Existing root, shop, grant, schema, trigger, and CAS checks remain authoritative.
  return public.platform_mobilerun_save_enabled_route(p_actor,p_tenant,p_epoch,p_revision,p_names);
 end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 -- Serialize with any claim before invalidating the route; running/submitting
 -- outcomes are retained for reconciliation, and are never replayed.
 perform 1 from platform_private.line_forward_booking_relay_lanes where tenant_id=p_tenant for update;
 perform public.platform_mobilerun_route_settings(p_actor,p_tenant,'save','off',p_epoch,p_revision,p_names);
 perform platform_private.line_forward_activate_shop_impl(p_actor,p_tenant,false,null,null,false);
 return public.platform_mobilerun_route_settings(p_actor,p_tenant,'read',null,null,null,null);
end $function$;
REVOKE ALL ON FUNCTION public.platform_mobilerun_save_route_switch(p_actor text, p_tenant uuid, p_epoch uuid, p_revision uuid, p_names text[], p_enabled boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.platform_mobilerun_save_route_switch(p_actor text, p_tenant uuid, p_epoch uuid, p_revision uuid, p_names text[], p_enabled boolean) TO service_role;

CREATE FUNCTION platform_private.line_forward_quota_view(p_tenant uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 select coalesce((select jsonb_build_object('unlimited',q.unlimited,
  'remaining',case when not q.unlimited then q.remaining end,
  'reserved',q.reserved,'available',case when not q.unlimited then q.remaining-q.reserved end,
  'revision',q.revision) from platform_private.line_forward_merchant_quotas q where q.tenant_id=p_tenant),
  jsonb_build_object('unlimited',true,'remaining',null,'reserved',0,'available',null,'revision',null))
$function$;
REVOKE ALL ON FUNCTION platform_private.line_forward_quota_view(p_tenant uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION platform_private.line_forward_quota_reserve(p_tenant uuid, p_jobs uuid[])
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare q platform_private.line_forward_merchant_quotas%rowtype; j record; added integer:=0;
begin
 if p_jobs is null or cardinality(p_jobs)=0 then return;end if;
 select * into q from platform_private.line_forward_merchant_quotas where tenant_id=p_tenant for update;
 if not found or q.unlimited then return;end if;
 for j in select job.id,job.status from unnest(p_jobs) with ordinality wanted(id,position)
  join platform_private.line_forward_booking_relay_jobs job on job.id=wanted.id
  where job.tenant_id=p_tenant and job.quota_state is null
   and job.status in ('queued','submitting','running')
  order by wanted.position for update of job
 loop
  if q.remaining-q.reserved-added>0 then
   update platform_private.line_forward_booking_relay_jobs set quota_state='reserved' where id=j.id;
   added:=added+1;
  elsif j.status='queued' then
   update platform_private.line_forward_booking_relay_jobs
    set status='cancelled',failure_reason='quota_exhausted',event_payload=null,updated_at=clock_timestamp() where id=j.id;
  else
   -- A newly configured limit cannot pretend an already submitted message did not happen.
   raise exception 'RELAY_QUOTA_BELOW_RESERVED';
  end if;
 end loop;
 if added>0 then
  update platform_private.line_forward_merchant_quotas set reserved=reserved+added,revision=gen_random_uuid() where tenant_id=p_tenant;
 end if;
end $function$;
REVOKE ALL ON FUNCTION platform_private.line_forward_quota_reserve(p_tenant uuid, p_jobs uuid[]) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION platform_private.line_forward_quota_reserve_inserted()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare shop record;
begin
 for shop in select n.tenant_id,array_agg(n.id order by n.booking_version,n.booking_id,n.event_kind,
  coalesce(d.position,1),n.id) as ids
  from quota_inserted_jobs n left join platform_private.line_forward_destination_bindings d on d.id=n.destination_id
  where n.status='queued' group by n.tenant_id order by n.tenant_id
 loop
  perform platform_private.line_forward_quota_reserve(shop.tenant_id,shop.ids);
 end loop;
 return null;
end $function$;
REVOKE ALL ON FUNCTION platform_private.line_forward_quota_reserve_inserted() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION platform_private.line_forward_quota_settle()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare charge boolean;
begin
 if old.quota_state is distinct from 'reserved' then return new;end if;
 if new.status='sent' then charge:=true;
 elsif new.status='cancelled' or (new.status='review' and new.failure_reason in
   ('chat_not_found','chat_ambiguous','login_required','contact_authorization_missing','route_revoked')) then charge:=false;
 else return new;end if;
 update platform_private.line_forward_merchant_quotas q
  set reserved=q.reserved-1,remaining=q.remaining-case when charge then 1 else 0 end,
   revision=gen_random_uuid()
  where q.tenant_id=old.tenant_id and q.reserved>0;
 if not found then raise exception 'RELAY_QUOTA_RESERVATION_MISSING';end if;
 new.quota_state:=case when charge then 'charged' else 'released' end;
 return new;
end $function$;
REVOKE ALL ON FUNCTION platform_private.line_forward_quota_settle() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.platform_mobilerun_quota_settings(p_actor text, p_tenant uuid, p_action text, p_value integer, p_expected_revision uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare q platform_private.line_forward_merchant_quotas%rowtype; old_value jsonb; new_value jsonb; pending uuid[];
begin
 perform platform_private.line_forward_require_platform_root(p_actor);
 if p_tenant is null or not exists(select 1 from platform_private.tenants where id=p_tenant)
 then raise exception 'PLATFORM_TENANT_NOT_FOUND';end if;
 if p_action='read' then return platform_private.line_forward_quota_view(p_tenant);end if;
 if p_action is null or p_action not in ('increase','decrease','unlimited-on','unlimited-off') or p_value is null
  or (p_action in ('increase','decrease') and p_value<=0)
  or (p_action in ('unlimited-on','unlimited-off') and p_value<>0) then raise exception 'RELAY_QUOTA_INVALID';end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 perform 1 from platform_private.line_forward_booking_relay_lanes where tenant_id=p_tenant for update;
 insert into platform_private.line_forward_merchant_quotas(tenant_id) values(p_tenant) on conflict do nothing;
 select * into strict q from platform_private.line_forward_merchant_quotas where tenant_id=p_tenant for update;
 if q.revision is distinct from p_expected_revision then raise exception 'RELAY_CONFIG_CONFLICT';end if;
 old_value:=platform_private.line_forward_quota_view(p_tenant)||jsonb_build_object('retainedRemaining',q.remaining);
 if p_action='increase' then
  if q.unlimited or q.remaining::bigint+p_value::bigint>2147483647 then raise exception 'RELAY_QUOTA_INVALID';end if;
  update platform_private.line_forward_merchant_quotas set remaining=remaining+p_value,revision=gen_random_uuid() where tenant_id=p_tenant;
 elsif p_action='decrease' then
  if q.unlimited then raise exception 'RELAY_QUOTA_INVALID';end if;
  if p_value>q.remaining-q.reserved then raise exception 'RELAY_QUOTA_BELOW_RESERVED';end if;
  update platform_private.line_forward_merchant_quotas set remaining=remaining-p_value,revision=gen_random_uuid() where tenant_id=p_tenant;
 else
  if q.unlimited=(p_action='unlimited-on') then raise exception 'RELAY_QUOTA_INVALID';end if;
  update platform_private.line_forward_merchant_quotas set unlimited=(p_action='unlimited-on'),revision=gen_random_uuid() where tenant_id=p_tenant;
  if p_action='unlimited-off' then
   -- Only current unfinished jobs ever qualify for an explicit newly finite limit.
   -- In-flight jobs take precedence; group queued jobs by event, then room position.
   select array_agg(id order by active desc,event_created,booking_id,event_kind,position,id) into pending from (
    select j.id,j.status in ('submitting','running') as active,j.booking_id,j.event_kind,
     min(j.created_at) over(partition by j.booking_id,j.event_kind) as event_created,coalesce(d.position,1) as position
    from platform_private.line_forward_booking_relay_jobs j
    left join platform_private.line_forward_destination_bindings d on d.id=j.destination_id
    where j.tenant_id=p_tenant and j.quota_state is null and j.status in ('queued','submitting','running')
   ) candidates;
   perform platform_private.line_forward_quota_reserve(p_tenant,pending);
   declare pair_booking uuid;
   begin
    for pair_booking in select j.booking_id from platform_private.line_forward_booking_relay_jobs j
     where j.tenant_id=p_tenant and j.quota_state='reserved' and j.pending_room_cancel->>'credit'='unlimited'
     group by j.booking_id order by min(j.created_at),j.booking_id
    loop
     perform platform_private.line_forward_allocate_room_pairs(p_tenant,pair_booking);
    end loop;
   end;
  end if;
 end if;
 new_value:=platform_private.line_forward_quota_view(p_tenant);
 insert into platform_private.line_forward_merchant_quota_changes(tenant_id,actor,action,amount,before_value,after_value)
 values(p_tenant,p_actor,p_action,p_value,old_value,new_value||jsonb_build_object('retainedRemaining',
  (select remaining from platform_private.line_forward_merchant_quotas where tenant_id=p_tenant)));
 return new_value;
end $function$;
REVOKE ALL ON FUNCTION public.platform_mobilerun_quota_settings(p_actor text, p_tenant uuid, p_action text, p_value integer, p_expected_revision uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.platform_mobilerun_quota_settings(p_actor text, p_tenant uuid, p_action text, p_value integer, p_expected_revision uuid) TO service_role;

CREATE FUNCTION public.platform_mobilerun_merchant_usage(p_tenant uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select jsonb_build_object('expiresAt',t.expires_at,'forwardingQuota',case when exists(
  select 1 from platform_private.line_forward_destination_lists l
  join platform_private.line_forward_destination_bindings d on d.list_id=l.id and d.active
  where l.tenant_id=t.id
 ) then platform_private.line_forward_quota_view(t.id)-'revision'-'remaining' end)
 from platform_private.tenants t where t.id=p_tenant
$function$;
REVOKE ALL ON FUNCTION public.platform_mobilerun_merchant_usage(p_tenant uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.platform_mobilerun_merchant_usage(p_tenant uuid) TO service_role;

CREATE FUNCTION platform_private.line_forward_relay_reconcile_start(p_tenant uuid, p_lease uuid)
 RETURNS text
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare next_phase text;
begin
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 perform 1 from platform_private.line_forward_booking_relay_lanes
 where tenant_id=p_tenant and phase='starting' and lease_id=p_lease and lease_until>clock_timestamp() for update;
 if not found then return null;end if;
 next_phase:=case when platform_private.line_forward_relay_stop_blocked()
  or exists(select 1 from platform_private.line_forward_device_cycle where singleton and phone_cycle is not null and not cycle_managed)
  then 'owned' else 'stopping' end;
 update platform_private.line_forward_booking_relay_lanes set phase=next_phase,idle_since=null where tenant_id=p_tenant;
 return next_phase;
end $function$;
REVOKE ALL ON FUNCTION platform_private.line_forward_relay_reconcile_start(p_tenant uuid, p_lease uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION platform_private.line_forward_booking_live_disposition(job platform_private.line_forward_booking_relay_jobs)
 RETURNS text
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare s text; booking_status text; tombstone boolean;
begin
 tombstone:=exists(select 1 from platform_private.line_forward_dispatch_events e
  where e.tenant_id=job.tenant_id and e.booking_id=job.booking_id and e.event_kind='cancelled');
 if job.event_kind='created' and tombstone and job.pending_room_cancel is null then return 'booking_cancelled';end if;

 select t.runtime_schema into s from platform_private.tenants t
 where t.id=job.tenant_id and (
   (t.runtime_schema='business_'||replace(t.id::text,'-',''))
 );
 if s is null then return 'route_revoked';end if;
 execute format('select status from %I.bookings where id=$1',s) into booking_status using job.booking_id;
 if job.event_kind='cancelled' then
  if booking_status is distinct from 'cancelled' or not exists(
   select 1 from platform_private.line_forward_booking_relay_jobs original
   where original.tenant_id=job.tenant_id and original.booking_id=job.booking_id
    and original.event_kind='created' and original.status='sent'
    and original.destination_id is not distinct from job.destination_id
    and original.chat_name is not distinct from job.chat_name
    and original.route_epoch is not distinct from job.route_epoch
    and original.acceptance_only=job.acceptance_only
    and (platform_private.line_forward_pair_route_current(original)
      or (job.paired_original_id is null and not exists(
        select 1 from platform_private.line_forward_dispatch_events e
         where e.tenant_id=job.tenant_id and e.booking_id=job.booking_id and e.event_kind='created' and e.force_all_rooms)))
    and (job.paired_original_id is null or (original.id=job.paired_original_id and tombstone
      and (job.quota_state is distinct from 'included' or original.quota_state='charged')))
  ) then return 'route_revoked';end if;
  return null;
 end if;
 if job.pending_room_cancel is not null then
  if tombstone and booking_status='cancelled' and platform_private.line_forward_pair_route_current(job)
   and exists(select 1 from platform_private.line_forward_dispatch_events e
    where e.tenant_id=job.tenant_id and e.booking_id=job.booking_id and e.event_kind='created' and e.force_all_rooms)
  then return null;end if;
  return 'route_revoked';
 end if;
 if booking_status='cancelled' then return 'booking_cancelled';end if;
 if booking_status in ('pending','confirmed') then return null;end if;
 return 'route_revoked';
exception when undefined_table or undefined_column or invalid_schema_name then
 return 'route_revoked';
end
$function$;
REVOKE ALL ON FUNCTION platform_private.line_forward_booking_live_disposition(job platform_private.line_forward_booking_relay_jobs) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION platform_private.line_forward_enqueue_delivered_cancellations(p_tenant uuid, p_booking uuid, p_version timestamp with time zone, p_payload jsonb, p_acceptance boolean)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare v_count integer;
begin
 if p_payload is null or jsonb_typeof(p_payload)<>'object' or p_version is null or p_acceptance is null
  or not exists(select 1 from platform_private.line_forward_booking_relay_lanes where tenant_id=p_tenant and enabled)
 then return 0;end if;
 insert into platform_private.line_forward_booking_relay_jobs(
  tenant_id,booking_id,booking_version,event_kind,event_payload,acceptance_only,
  destination_id,chat_name,route_epoch,route_mode)
 select j.tenant_id,j.booking_id,p_version,'cancelled',p_payload,j.acceptance_only,
  j.destination_id,j.chat_name,j.route_epoch,j.route_mode
 from platform_private.line_forward_booking_relay_jobs j
 where j.tenant_id=p_tenant and j.booking_id=p_booking and j.event_kind='created'
  and j.status='sent' and j.acceptance_only=p_acceptance
  and (
   (j.destination_id is not null and j.route_mode='dedicated'
    and platform_private.line_forward_destination_is_current(p_tenant,j.route_epoch,j.destination_id))
  )
 on conflict on constraint line_forward_event_destination_once do nothing;
 get diagnostics v_count=row_count;
 if v_count>0 then update platform_private.line_forward_booking_relay_lanes
  set idle_since=null where tenant_id=p_tenant;end if;
 return v_count;
end $function$;
REVOKE ALL ON FUNCTION platform_private.line_forward_enqueue_delivered_cancellations(p_tenant uuid, p_booking uuid, p_version timestamp with time zone, p_payload jsonb, p_acceptance boolean) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.mobilerun_relay_claim_warm(p_tenant uuid, p_lease uuid, p_finished uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare next_tenant uuid; until_at timestamptz;
begin
 if p_tenant is null or p_lease is null or p_finished is null then return null;end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 select l.lease_until into until_at from platform_private.line_forward_booking_relay_lanes l
 where l.tenant_id=p_tenant and l.enabled and l.phase='owned' and l.lease_id=p_lease
  and l.lease_until>clock_timestamp() for update;
 if not found then return null;end if;
 -- A durable successful provider outcome from this lease, never an unknown
 -- submission or a historical receipt from another shop or prior lease.
 if not exists(select 1 from platform_private.line_forward_booking_relay_jobs j
  where j.id=p_finished and j.tenant_id=p_tenant and j.status='sent'
    and j.provider_task_id is not null and j.updated_at>=until_at-interval '45 seconds')
 then return null;end if;
 if exists(select 1 from platform_private.line_forward_booking_relay_jobs j
   where j.status in ('submitting','running')) then return null;end if;
 -- Exactly the scheduler's current global ordering. If another shop is
 -- older, release this lease and let the normal scheduler hand it over.
 next_tenant:=platform_private.line_forward_relay_ordinary_candidate();
 if next_tenant is distinct from p_tenant then return null;end if;

  declare claimed jsonb;
  begin
    claimed:=public.mobilerun_relay_worker(p_tenant,'claim',p_lease,null,null);
    if claimed is not null and exists(
      select 1 from platform_private.line_forward_booking_relay_jobs prev
      join platform_private.line_forward_booking_relay_jobs nxt
        on nxt.id=(claimed->>'id')::uuid and nxt.id<>prev.id and nxt.status='submitting'
       and nxt.tenant_id=prev.tenant_id and nxt.destination_id=prev.destination_id
       and nxt.route_epoch=prev.route_epoch and nxt.chat_name=prev.chat_name
      join platform_private.line_forward_device_cycle r
        on r.singleton and r.cycle_managed and r.phone_cycle is not null
       and prev.updated_at>=r.cycle_started_at
      -- The shop that started the phone can have handed it over. Only the
      -- currently locked lane and that shop's own fresh receipt count.
      join platform_private.line_forward_booking_relay_lanes l
        on l.tenant_id=p_tenant and l.enabled and l.phase='owned'
       and l.lease_id=p_lease and l.lease_until>clock_timestamp()
      where prev.id=p_finished and prev.tenant_id=p_tenant and prev.status='sent'
        and prev.provider_task_id is not null and prev.updated_at>=clock_timestamp()-interval '45 seconds'
        and prev.id=(select j.id from platform_private.line_forward_booking_relay_jobs j
          where j.status in ('sent','review') order by j.updated_at desc,j.id desc limit 1)
        and platform_private.line_forward_pair_route_current(prev)
        and platform_private.line_forward_pair_route_current(nxt)
    ) then
      return claimed||jsonb_build_object('continueCurrentRoom',true);
    end if;
    return claimed;
  end;
end $function$;
REVOKE ALL ON FUNCTION public.mobilerun_relay_claim_warm(p_tenant uuid, p_lease uuid, p_finished uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mobilerun_relay_claim_warm(p_tenant uuid, p_lease uuid, p_finished uuid) TO service_role;

CREATE FUNCTION platform_private.line_forward_relay_stamp_phase()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
 new.phase_changed_at:=case when new.phase is distinct from old.phase
   then clock_timestamp() else old.phase_changed_at end;
 return new;
end $function$;
REVOKE ALL ON FUNCTION platform_private.line_forward_relay_stamp_phase() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.mobilerun_relay_stop_after_receipt(p_tenant uuid, p_lease uuid, p_finished uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare until_at timestamptz;
begin
 if p_tenant is null or p_lease is null or p_finished is null then return false;end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 select l.lease_until into until_at from platform_private.line_forward_booking_relay_lanes l
 where l.tenant_id=p_tenant and l.phase='owned' and l.lease_id=p_lease and l.lease_until>clock_timestamp() for update;
 if not found then return false;end if;
 if not exists(select 1 from platform_private.line_forward_booking_relay_jobs j
   where j.id=p_finished and j.tenant_id=p_tenant and j.status='sent'
    and j.provider_task_id is not null and j.updated_at>=until_at-interval '45 seconds')
 then return false;end if;
 if platform_private.line_forward_relay_stop_blocked() then return false;end if;

 if exists(select 1 from platform_private.line_forward_device_cycle where singleton and phone_cycle is not null and not cycle_managed) then
  update platform_private.line_forward_booking_relay_lanes set phase='off',idle_since=null where tenant_id=p_tenant;
  return false;
 end if;
 update platform_private.line_forward_booking_relay_lanes set phase='stopping' where tenant_id=p_tenant;
 return true;
end $function$;
REVOKE ALL ON FUNCTION public.mobilerun_relay_stop_after_receipt(p_tenant uuid, p_lease uuid, p_finished uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mobilerun_relay_stop_after_receipt(p_tenant uuid, p_lease uuid, p_finished uuid) TO service_role;

CREATE FUNCTION platform_private.line_forward_assign_reply_reference()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
 new.reply_reference:=case when new.event_kind='created' then pg_catalog.gen_random_uuid() else null end;
 return new;
end $function$;
REVOKE ALL ON FUNCTION platform_private.line_forward_assign_reply_reference() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.mobilerun_relay_claimed_payload(p_tenant uuid, p_lease uuid, p_job uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare facts jsonb; ref uuid;
begin
 facts:=platform_private.line_forward_relay_claimed_payload(p_tenant,p_lease,p_job);
 if facts is null then return null; end if;
 facts:=facts-'replyReference';
 select e.reply_reference into ref
 from platform_private.line_forward_booking_relay_jobs j
 join platform_private.line_forward_dispatch_events e
   on e.tenant_id=j.tenant_id and e.booking_id=j.booking_id and e.event_kind='created'
 where j.tenant_id=p_tenant and j.id=p_job and j.status='submitting';
 -- Historic originals must not acquire a reference merely because a later
 -- cancellation occurs. No new authorization or cross-shop lookup exists.
 return case when ref is null then facts else facts||jsonb_build_object('replyReference',ref) end;
end $function$;
REVOKE ALL ON FUNCTION public.mobilerun_relay_claimed_payload(p_tenant uuid, p_lease uuid, p_job uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mobilerun_relay_claimed_payload(p_tenant uuid, p_lease uuid, p_job uuid) TO service_role;

CREATE FUNCTION platform_private.line_forward_relay_next_tenant_normal()
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare owners uuid[]; active uuid[]; owner_phase text; candidate uuid;
begin
 if exists(select 1 from platform_private.line_forward_booking_relay_lanes where lease_until>clock_timestamp()) then return null;end if;
 select array(select tenant_id from platform_private.line_forward_booking_relay_lanes where phase<>'off' limit 2) into owners;
 select array(select tenant_id from platform_private.line_forward_booking_relay_jobs where status in ('submitting','running') limit 2) into active;
 if cardinality(owners)>1 or cardinality(active)>1 then return null;end if;
 if owners[1] is not null then
  select phase into owner_phase from platform_private.line_forward_booking_relay_lanes where tenant_id=owners[1];
  if owner_phase='review' or (active[1] is not null and active[1]<>owners[1]) then return null;end if;
  if owner_phase in ('starting','stopping') then return owners[1];end if;
 end if;
 if active[1] is not null then return active[1];end if;
 candidate:=platform_private.line_forward_relay_ordinary_candidate();
 return coalesce(candidate,owners[1]);
end $function$;
REVOKE ALL ON FUNCTION platform_private.line_forward_relay_next_tenant_normal() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.mobilerun_relay_device_cycle(p_tenant uuid, p_lease uuid, p_action text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare lane platform_private.line_forward_booking_relay_lanes; normal_work boolean;
begin
 if p_tenant is null or p_lease is null then return null;end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 if p_action is null or p_action not in ('adopt_ready','release_external_idle','observe_external_stop') then return null;end if;
 select * into lane from platform_private.line_forward_booking_relay_lanes where tenant_id=p_tenant
 and lease_id=p_lease and lease_until>clock_timestamp() for update;
 if not found then return null;end if;
 normal_work:=exists(select 1 from platform_private.line_forward_booking_relay_jobs j
 join platform_private.line_forward_booking_relay_lanes l using(tenant_id)
 where j.status in('submitting','running') or (l.enabled and j.status='queued' and platform_private.line_forward_queue_disposition(j) is null));
 case p_action
 when 'adopt_ready' then
  -- Only trusted server after fresh status of exact device, not a webhook
  -- status assertion. Never take an active or differently owned phone.
  if lane.phase<>'off' or not lane.enabled
   or (platform_private.line_forward_relay_ordinary_candidate() is not null and platform_private.line_forward_relay_ordinary_candidate() is distinct from p_tenant)
   or exists(select 1 from platform_private.line_forward_booking_relay_lanes where phase<>'off')
   or exists(select 1 from platform_private.line_forward_booking_relay_jobs where status in('submitting','running'))
   or not (exists(select 1 from platform_private.line_forward_booking_relay_jobs j where j.tenant_id=p_tenant and j.status='queued' and platform_private.line_forward_queue_disposition(j) is null)
)
  then return 'false'::jsonb;end if;
  update platform_private.line_forward_device_cycle set
   phone_cycle=coalesce(phone_cycle,pg_catalog.gen_random_uuid()),cycle_started_at=coalesce(cycle_started_at,clock_timestamp()),
   cycle_managed=false,cycle_tenant=p_tenant where singleton;
  update platform_private.line_forward_booking_relay_lanes set phase='owned',idle_since=null where tenant_id=p_tenant;
  return 'true'::jsonb;
 when 'release_external_idle' then
  if lane.phase<>'owned' or not exists(select 1 from platform_private.line_forward_device_cycle where singleton and phone_cycle is not null and not cycle_managed)
   or normal_work then return 'false'::jsonb;end if;
  update platform_private.line_forward_booking_relay_lanes set phase='off',idle_since=null where tenant_id=p_tenant;
  return 'true'::jsonb;
 when 'observe_external_stop' then
  if lane.phase<>'off' or not exists(select 1 from platform_private.line_forward_device_cycle where singleton and not cycle_managed and cycle_tenant=p_tenant)
   or exists(select 1 from platform_private.line_forward_booking_relay_lanes where phase<>'off') then return 'false'::jsonb;end if;
  update platform_private.line_forward_device_cycle set phone_cycle=null,cycle_started_at=null,cycle_managed=false,cycle_tenant=null where singleton;
  return 'true'::jsonb;
 else return null;
 end case;
end $function$;
REVOKE ALL ON FUNCTION public.mobilerun_relay_device_cycle(p_tenant uuid, p_lease uuid, p_action text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mobilerun_relay_device_cycle(p_tenant uuid, p_lease uuid, p_action text) TO service_role;

CREATE FUNCTION public.mobilerun_relay_next_work()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare tenant uuid;
begin
 tenant:=public.mobilerun_relay_next_tenant();
 if tenant is null then return null;end if;
 return jsonb_build_object('tenantId',tenant,'replyRelevant',false);
end $function$;
REVOKE ALL ON FUNCTION public.mobilerun_relay_next_work() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mobilerun_relay_next_work() TO service_role;

CREATE FUNCTION public.mobilerun_relay_acquire_work(p_tenant uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare l uuid;
begin
 if p_tenant is null then return null;end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 l:=platform_private.line_forward_relay_acquire(p_tenant);
 if l is null then return null;end if;
 return jsonb_build_object('lease',l);
end $function$;
REVOKE ALL ON FUNCTION public.mobilerun_relay_acquire_work(p_tenant uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mobilerun_relay_acquire_work(p_tenant uuid) TO service_role;

CREATE FUNCTION platform_private.line_forward_warm_room()
 RETURNS TABLE(tenant_id uuid, destination_id uuid, route_epoch uuid)
 LANGUAGE sql
 SET search_path TO ''
AS $function$
 with last_task as (
  select j.id,j.tenant_id,j.destination_id,j.route_epoch,j.updated_at,j.status='sent' and j.provider_task_id is not null and j.route_mode='dedicated' as verified
  from platform_private.line_forward_booking_relay_jobs j where j.status in('sent','review') and j.updated_at>=clock_timestamp()-interval '45 seconds'
 ), recent as (select * from last_task order by updated_at desc,id desc limit 1)
 select j.tenant_id,j.destination_id,j.route_epoch from recent j
 join platform_private.line_forward_device_cycle r on r.singleton and r.phone_cycle is not null and j.updated_at>=r.cycle_started_at
 where j.verified and j.updated_at>=clock_timestamp()-interval '45 seconds'
 and platform_private.line_forward_destination_is_current(j.tenant_id,j.route_epoch,j.destination_id)
 and exists(select 1 from platform_private.line_forward_booking_relay_lanes l where l.tenant_id=j.tenant_id and l.phase='owned' and l.enabled)
 and not exists(select 1 from platform_private.line_forward_booking_relay_jobs x join platform_private.line_forward_booking_relay_lanes l using(tenant_id)
 where x.status in('submitting','running') or (l.enabled and x.status='queued' and x.created_at<=clock_timestamp()-interval '4 minutes' and platform_private.line_forward_queue_disposition(x) is null))
$function$;
REVOKE ALL ON FUNCTION platform_private.line_forward_warm_room() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION platform_private.line_forward_relay_ordinary_candidate()
 RETURNS uuid
 LANGUAGE sql
 SET search_path TO ''
AS $function$
 select j.tenant_id from platform_private.line_forward_booking_relay_jobs j join platform_private.line_forward_booking_relay_lanes l using(tenant_id)
 left join lateral platform_private.line_forward_warm_room() r on r.tenant_id=j.tenant_id and r.destination_id=j.destination_id and r.route_epoch=j.route_epoch
 where l.enabled and j.status='queued' and platform_private.line_forward_queue_disposition(j) is null
 order by (r.tenant_id is not null) desc,j.created_at,j.id limit 1
$function$;
REVOKE ALL ON FUNCTION platform_private.line_forward_relay_ordinary_candidate() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION platform_private.line_forward_device_cycle_start()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
 if old.phase is distinct from 'starting' and new.phase='starting' then
  update platform_private.line_forward_device_cycle set phone_cycle=pg_catalog.gen_random_uuid(),cycle_started_at=clock_timestamp(),cycle_managed=true,cycle_tenant=new.tenant_id where singleton;
 end if;
 return new;
end $function$;
REVOKE ALL ON FUNCTION platform_private.line_forward_device_cycle_start() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.mobilerun_relay_ready_hint_work(p_ready boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare work jsonb; chosen uuid;
begin
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 work:=public.mobilerun_relay_next_work();if work is not null then return work;end if;
 if exists(select 1 from platform_private.line_forward_booking_relay_lanes where phase<>'off' or lease_until>clock_timestamp())

 or exists(select 1 from platform_private.line_forward_booking_relay_jobs where status in('submitting','running')) then return null;end if;

 if p_ready=false then
  select r.cycle_tenant into chosen from platform_private.line_forward_device_cycle r join platform_private.line_forward_booking_relay_lanes l on l.tenant_id=r.cycle_tenant where r.singleton and r.phone_cycle is not null and not r.cycle_managed and l.enabled;
 end if;
 if chosen is null then return null;end if;
 return jsonb_build_object('tenantId',chosen);
end $function$;
REVOKE ALL ON FUNCTION public.mobilerun_relay_ready_hint_work(p_ready boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mobilerun_relay_ready_hint_work(p_ready boolean) TO service_role;

CREATE FUNCTION public.mobilerun_relay_webhook_wake_device(p_event uuid, p_ready boolean)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
 if p_event is null or p_ready is null then return false;end if;
 delete from platform_private.line_forward_device_webhook_receipts where received_at<clock_timestamp()-interval '25 hours';
 insert into platform_private.line_forward_device_webhook_receipts(event_id) values(p_event) on conflict do nothing;
 if not found then return false;end if;
 return public.mobilerun_relay_ready_hint_work(p_ready) is not null;
end $function$;
REVOKE ALL ON FUNCTION public.mobilerun_relay_webhook_wake_device(p_event uuid, p_ready boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mobilerun_relay_webhook_wake_device(p_event uuid, p_ready boolean) TO service_role;

CREATE FUNCTION platform_private.line_forward_force_room_view(p_tenant uuid)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$
 select jsonb_build_object('enabled',coalesce(s.enabled,false),'revision',s.revision,
  'eligibleRooms',case when l.enabled and t.status='active' and ((to_jsonb(t)->>'starts_at')::timestamptz is null or (to_jsonb(t)->>'starts_at')::timestamptz<=statement_timestamp()) and (t.expires_at is null or t.expires_at>clock_timestamp())
   then (select count(*) from platform_private.line_forward_destination_targets(t.id) d
    where d.route_mode='dedicated' and platform_private.line_forward_current_contact_grant(
      t.id,d.destination_id,d.route_epoch,null,clock_timestamp()))
   else 0 end)
 from platform_private.tenants t
 left join platform_private.line_forward_force_room_settings s on s.tenant_id=t.id
 left join platform_private.line_forward_booking_relay_lanes l on l.tenant_id=t.id
 where t.id=p_tenant
$function$;
REVOKE ALL ON FUNCTION platform_private.line_forward_force_room_view(p_tenant uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.platform_mobilerun_delivery_controls(p_actor text, p_tenant uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare quota jsonb;
begin
 quota:=public.platform_mobilerun_quota_settings(p_actor,p_tenant,'read',null,null);
 return jsonb_build_object('quota',quota,'forceAllRooms',platform_private.line_forward_force_room_view(p_tenant));
end $function$;
REVOKE ALL ON FUNCTION public.platform_mobilerun_delivery_controls(p_actor text, p_tenant uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.platform_mobilerun_delivery_controls(p_actor text, p_tenant uuid) TO service_role;

CREATE FUNCTION public.platform_mobilerun_force_all_rooms(p_actor text, p_tenant uuid, p_enabled boolean, p_expected_revision uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
 perform platform_private.line_forward_require_platform_root(p_actor);
 if p_tenant is null or not exists(select 1 from platform_private.tenants where id=p_tenant)
 then raise exception 'PLATFORM_TENANT_NOT_FOUND';end if;
 if p_enabled is null then raise exception 'RELAY_ROUTE_INVALID';end if;

 -- Serialize policy changes with the creation event that snapshots them.
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);

 -- A null expected version can only create a first row. An older writer
 -- cannot overwrite a newer version, even on simultaneous first saves.
 if p_expected_revision is null then
  insert into platform_private.line_forward_force_room_settings(tenant_id,enabled)
   values(p_tenant,p_enabled) on conflict(tenant_id) do nothing;
 else
  update platform_private.line_forward_force_room_settings set enabled=p_enabled,revision=gen_random_uuid()
   where tenant_id=p_tenant and revision=p_expected_revision;
 end if;
 if not found then raise exception 'RELAY_CONFIG_CONFLICT';end if;
 return platform_private.line_forward_force_room_view(p_tenant);
end $function$;
REVOKE ALL ON FUNCTION public.platform_mobilerun_force_all_rooms(p_actor text, p_tenant uuid, p_enabled boolean, p_expected_revision uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.platform_mobilerun_force_all_rooms(p_actor text, p_tenant uuid, p_enabled boolean, p_expected_revision uuid) TO service_role;

CREATE FUNCTION platform_private.line_forward_snapshot_force_rooms()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare settings jsonb;
begin
 new.force_all_rooms:=false;
 if exists(select 1 from platform_private.line_forward_force_room_settings s
   where s.tenant_id=new.tenant_id and s.enabled) then
  settings:=platform_private.line_forward_force_room_view(new.tenant_id);
  new.force_all_rooms:=coalesce((settings->>'enabled')::boolean and (settings->>'eligibleRooms')::integer>=2,false);
 end if;
 return new;
end $function$;
REVOKE ALL ON FUNCTION platform_private.line_forward_snapshot_force_rooms() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION platform_private.line_forward_pair_route_current(j platform_private.line_forward_booking_relay_jobs)
 RETURNS boolean
 LANGUAGE sql
 SET search_path TO ''
AS $function$
 select not j.acceptance_only and j.destination_id is not null and j.route_mode='dedicated'
  and exists(select 1 from platform_private.line_forward_booking_relay_lanes l
   join platform_private.tenants t on t.id=l.tenant_id
   where l.tenant_id=j.tenant_id and l.enabled and t.status='active'
    and ((to_jsonb(t)->>'starts_at')::timestamptz is null or (to_jsonb(t)->>'starts_at')::timestamptz<=statement_timestamp()) and (t.expires_at is null or t.expires_at>clock_timestamp()))
  and platform_private.line_forward_destination_is_current(j.tenant_id,j.route_epoch,j.destination_id)
  and platform_private.line_forward_current_contact_grant(
   j.tenant_id,j.destination_id,j.route_epoch,j.booking_id,j.created_at)
$function$;
REVOKE ALL ON FUNCTION platform_private.line_forward_pair_route_current(j platform_private.line_forward_booking_relay_jobs) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION platform_private.line_forward_allocate_room_pairs(p_tenant uuid, p_booking uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare q platform_private.line_forward_merchant_quotas; item record; spare integer; waiting integer;
begin
 select * into q from platform_private.line_forward_merchant_quotas where tenant_id=p_tenant for update;
 if not found or q.unlimited then return;end if;
 select count(*) into waiting from platform_private.line_forward_booking_relay_jobs
  where tenant_id=p_tenant and booking_id=p_booking and status='queued'
    and quota_state='reserved' and pending_room_cancel->>'credit'='unlimited';
 spare:=q.remaining-q.reserved+waiting;
 -- Preserve committed submissions first. Assign complete pairs in saved room
 -- order, allowing only the final unpaired point to include the second leg.
 for item in select j.id,j.status from platform_private.line_forward_booking_relay_jobs j
  join platform_private.line_forward_destination_bindings d on d.id=j.destination_id
  where j.tenant_id=p_tenant and j.booking_id=p_booking and j.quota_state='reserved'
   and j.pending_room_cancel->>'credit'='unlimited'
  order by (j.status='queued'),d.position,j.id for update of j
 loop
  if item.status='queued' then
   if spare=0 then
    update platform_private.line_forward_booking_relay_jobs set status='cancelled',failure_reason='quota_exhausted',
     event_payload=null,updated_at=clock_timestamp() where id=item.id;
    continue;
   end if;
   spare:=spare-1;
  end if;
  update platform_private.line_forward_booking_relay_jobs
   set pending_room_cancel=pending_room_cancel||jsonb_build_object('credit',case when spare>0 then 'reserved' else 'included' end)
   where id=item.id;
  spare:=greatest(0,spare-1);
 end loop;
 -- Settle skipped originals before increasing reserved, preserving coverage
 -- even when two outstanding originals become one fully paid pair.
 update platform_private.line_forward_merchant_quotas
  set reserved=remaining-spare,revision=gen_random_uuid()
  where tenant_id=p_tenant and reserved<>remaining-spare;
end $function$;
REVOKE ALL ON FUNCTION platform_private.line_forward_allocate_room_pairs(p_tenant uuid, p_booking uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION platform_private.line_forward_arm_room_pairs(p_tenant uuid, p_booking uuid, p_version timestamp with time zone, p_payload jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
 if p_version is null or not exists(select 1 from platform_private.line_forward_dispatch_events e
   where e.tenant_id=p_tenant and e.booking_id=p_booking and e.event_kind='created' and e.force_all_rooms)
  or (platform_private.line_forward_force_room_view(p_tenant)->>'eligibleRooms')::integer<2
 then return false;end if;
 update platform_private.line_forward_booking_relay_jobs j
 set pending_room_cancel=jsonb_build_object('version',p_version,'payload',p_payload,'credit','unlimited')
 where j.tenant_id=p_tenant and j.booking_id=p_booking and j.event_kind='created'
   and j.status in ('queued','submitting','running')
   and j.event_payload is not null and platform_private.line_forward_pair_route_current(j);
 if not found then return false;end if;
 update platform_private.line_forward_booking_relay_jobs set status='cancelled',
   failure_reason='booking_cancelled',event_payload=null,updated_at=clock_timestamp()
  where tenant_id=p_tenant and booking_id=p_booking and event_kind='created'
   and status='queued' and pending_room_cancel is null;
 -- Previously delivered rooms still pay the usual price. They cannot draw
 -- from a credit already held for an undelivered original.
 perform platform_private.line_forward_enqueue_delivered_cancellations(p_tenant,p_booking,p_version,p_payload,false);
 perform platform_private.line_forward_allocate_room_pairs(p_tenant,p_booking);
 return true;
end $function$;
REVOKE ALL ON FUNCTION platform_private.line_forward_arm_room_pairs(p_tenant uuid, p_booking uuid, p_version timestamp with time zone, p_payload jsonb) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION platform_private.line_forward_force_room_priority(p_tenant uuid, p_preferred uuid)
 RETURNS uuid
 LANGUAGE sql
 SET search_path TO ''
AS $function$
 select coalesce((
  select j.id
  from platform_private.line_forward_booking_relay_jobs chosen
  join platform_private.line_forward_dispatch_events e on e.tenant_id=chosen.tenant_id
    and e.booking_id=chosen.booking_id and e.event_kind='created' and e.force_all_rooms
  join platform_private.line_forward_destination_bindings current_room on current_room.id=chosen.destination_id
  join platform_private.line_forward_booking_relay_jobs j on j.tenant_id=chosen.tenant_id
    and j.booking_id=chosen.booking_id and j.route_epoch=chosen.route_epoch
  join platform_private.line_forward_destination_bindings d on d.id=j.destination_id
    and d.list_id=current_room.list_id and d.active and d.position<current_room.position
  where chosen.id=p_preferred and chosen.tenant_id=p_tenant and chosen.status='queued'
    and not chosen.acceptance_only and j.status='queued' and not j.acceptance_only
    and platform_private.line_forward_queue_disposition(j) is null
  order by d.position,j.created_at,j.id limit 1
 ),p_preferred)
$function$;
REVOKE ALL ON FUNCTION platform_private.line_forward_force_room_priority(p_tenant uuid, p_preferred uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION platform_private.line_forward_finish_room_pair()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare credit text:=old.pending_room_cancel->>'credit';
begin
 if tg_when='BEFORE' then
  if new.status in ('sent','cancelled') or (new.status='review' and new.failure_reason in
   ('chat_not_found','chat_ambiguous','login_required','contact_authorization_missing','route_revoked'))
  then new.pending_room_cancel:=null;end if;
  return new;
 end if;
 if new.status='sent' and platform_private.line_forward_pair_route_current(new) then
  -- A finite original stays chargeable even if the shop goes unlimited.
  -- The second leg admitted during unlimited must survive a return to zero.
  if credit='unlimited' and new.quota_state='charged' and exists(
    select 1 from platform_private.line_forward_merchant_quotas q where q.tenant_id=new.tenant_id and q.unlimited)
  then credit:='included';end if;
  if credit='included' and new.quota_state is distinct from 'charged' then
   raise exception 'MOBILERUN_PAIR_CHARGE_MISSING';end if;
  insert into platform_private.line_forward_booking_relay_jobs(
   tenant_id,booking_id,booking_version,event_kind,event_payload,acceptance_only,
   destination_id,chat_name,route_epoch,route_mode,quota_state,paired_original_id)
  values(new.tenant_id,new.booking_id,(old.pending_room_cancel->>'version')::timestamptz,
   'cancelled',old.pending_room_cancel->'payload',false,new.destination_id,new.chat_name,
   new.route_epoch,new.route_mode,nullif(credit,'unlimited'),new.id)
  on conflict on constraint line_forward_event_destination_once do nothing;
  if found then
   update platform_private.line_forward_booking_relay_lanes set idle_since=null where tenant_id=new.tenant_id;
   return null;
  end if;
 end if;
 if credit='reserved' then
  update platform_private.line_forward_merchant_quotas set reserved=reserved-1,revision=gen_random_uuid()
   where tenant_id=new.tenant_id and reserved>0;
  if not found then raise exception 'MOBILERUN_PAIR_RESERVATION_MISSING';end if;
 end if;
 return null;
end $function$;
REVOKE ALL ON FUNCTION platform_private.line_forward_finish_room_pair() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION platform_private.line_forward_relay_track_stop_review()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
 if tg_op='INSERT' or new.status is distinct from old.status or new.failure_reason is distinct from old.failure_reason then
  new.stop_review_pending:=new.status='review' and new.failure_reason is not distinct from 'uncertain';
 end if;
 return new;
end $function$;
REVOKE ALL ON FUNCTION platform_private.line_forward_relay_track_stop_review() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.mobilerun_relay_quarantine_terminal(p_tenant uuid, p_lease uuid, p_job uuid, p_task text, p_terminal_status text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
 cycle_id uuid;
 job platform_private.line_forward_booking_relay_jobs;
 cancel_version timestamptz;
begin
 if p_terminal_status is null or p_terminal_status not in ('completed','failed','cancelled')
  or nullif(btrim(p_task),'') is null then return false;end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 perform 1 from platform_private.line_forward_booking_relay_lanes
  where tenant_id=p_tenant and phase in ('owned','off') and lease_id=p_lease and lease_until>clock_timestamp() for update;
 if not found then return false;end if;
 select * into job from platform_private.line_forward_booking_relay_jobs
  where tenant_id=p_tenant and id=p_job and status='running' and provider_task_id=p_task for update;
 if not found then return false;end if;

 select phone_cycle into cycle_id from platform_private.line_forward_device_cycle where singleton for update;
 if job.event_kind='created' then
  select (deferred_cancel->>'version')::timestamptz into cancel_version
   from platform_private.line_forward_dispatch_events
   where tenant_id=p_tenant and booking_id=job.booking_id and event_kind='cancelled';
 end if;
 if public.mobilerun_relay_record_outcome(p_tenant,p_lease,p_job,'review','uncertain') is not true
 then return false;end if;
 -- Missing cycle identity leaves a manual review with the original stop block.
 if cycle_id is null then return true;end if;
 update platform_private.line_forward_booking_relay_jobs
  set review_terminal_status=p_terminal_status,review_lease=p_lease,review_device_cycle=cycle_id,
   review_cancel_version=coalesce((job.pending_room_cancel->>'version')::timestamptz,cancel_version),
   stop_review_pending=false
  where tenant_id=p_tenant and id=p_job and status='review' and failure_reason='uncertain'
   and provider_task_id=p_task and stop_review_pending;
 if not found then raise exception 'MOBILERUN_TERMINAL_REVIEW_NOT_RECORDED';end if;
 return true;
end $function$;
REVOKE ALL ON FUNCTION public.mobilerun_relay_quarantine_terminal(p_tenant uuid, p_lease uuid, p_job uuid, p_task text, p_terminal_status text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mobilerun_relay_quarantine_terminal(p_tenant uuid, p_lease uuid, p_job uuid, p_task text, p_terminal_status text) TO service_role;

CREATE FUNCTION platform_private.line_forward_relay_stop_blocked()
 RETURNS boolean
 LANGUAGE sql
 SET search_path TO ''
AS $function$
 select exists(select 1 from platform_private.line_forward_booking_relay_jobs j
  where j.stop_review_pending and not exists(
   select 1 from platform_private.line_forward_device_cycle u
   join platform_private.line_forward_booking_relay_lanes l on l.tenant_id=u.cycle_tenant
   where u.singleton and u.cycle_managed and u.phone_cycle is not null and u.cycle_tenant=j.tenant_id
    and l.enabled and l.phase='owned' and l.lease_id is not null and l.lease_until>clock_timestamp()
    and j.status='review' and j.failure_reason='uncertain' and j.provider_task_id is null
    and j.review_lease is null and j.updated_at<u.cycle_started_at))
 or exists(select 1 from platform_private.line_forward_booking_relay_lanes
   where lease_until>clock_timestamp() offset 1)
 or exists(select 1 from platform_private.line_forward_booking_relay_jobs j
   join platform_private.line_forward_booking_relay_lanes l on j.review_lease=l.lease_id
   where j.status='review' and j.review_lease is not null and l.lease_until>clock_timestamp())
 or (exists(select 1 from platform_private.line_forward_booking_relay_jobs where status='review' and review_lease is not null)
   and not exists(select 1 from platform_private.line_forward_device_cycle where singleton and phone_cycle is not null))
 or exists(select 1 from platform_private.line_forward_booking_relay_jobs j
  join platform_private.line_forward_booking_relay_lanes l using(tenant_id)
  where j.status in ('submitting','running') or
   (l.enabled and j.status='queued' and platform_private.line_forward_queue_disposition(j) is null))
$function$;
REVOKE ALL ON FUNCTION platform_private.line_forward_relay_stop_blocked() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION platform_private.line_forward_relay_stop_due(lane platform_private.line_forward_booking_relay_lanes)
 RETURNS boolean
 LANGUAGE sql
 SET search_path TO ''
AS $function$
 select coalesce(lane.idle_since<=clock_timestamp()-interval '12 seconds',false)
 or (lane.phase='owned' and exists(select 1 from platform_private.line_forward_booking_relay_jobs j
   where j.event_kind='created' and j.status='cancelled' and j.failure_reason='booking_cancelled'
    and j.updated_at>=lane.phase_changed_at))
$function$;
REVOKE ALL ON FUNCTION platform_private.line_forward_relay_stop_due(lane platform_private.line_forward_booking_relay_lanes) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.platform_root_mobilerun_sent_rooms(p_slug text, p_session_hash text, p_bookings uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare scope jsonb; tenant uuid; route_epoch uuid; marker text; rooms jsonb; receipts jsonb;
begin
 scope:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 tenant:=(scope->>'tenantId')::uuid;
 if scope->>'business' is distinct from p_slug or scope->>'settingsOnly'='true' or
   scope#>>'{features,booking}' is distinct from 'true' then
  return jsonb_build_object('revision',null,'rooms','{}'::jsonb);
 end if;
 if p_bookings is null or cardinality(p_bookings)>200 or array_position(p_bookings,null) is not null then
  raise exception 'PLATFORM_INVALID_INPUT';
 end if;
 select mode.epoch into route_epoch
 from platform_private.line_forward_route_modes mode
 join platform_private.line_forward_booking_relay_lanes lane using(tenant_id)
 where mode.tenant_id=tenant and mode.mode='dedicated' and lane.enabled;
 -- Terminal successful writes have an updated_at and a stable unique ID; this
 -- indexed marker lets the existing native sync check invalidate room labels.
 select updated_at::text||':'||id::text into marker
 from platform_private.line_forward_booking_relay_jobs
 where tenant_id=tenant and status='sent' and chat_name is not null and not acceptance_only
 order by updated_at desc,id desc limit 1;
 -- Historical receipt visibility is independent of the current forwarding switch.
 -- For an inactive route with no successful history there is still no marker,
 -- so the existing sync client need not fetch an empty detail batch.
 if route_epoch is null and marker is null then
  return jsonb_build_object('revision',null,'rooms','{}'::jsonb);
 end if;
 marker:=pg_catalog.md5(coalesce(route_epoch::text,'historical')||':'||coalesce(marker,'empty'));
 -- updated_at is stamped by the existing durable terminal 'sent' transition.
 -- A later retry cannot rewrite a terminal outcome. For duplicate historic
 -- room names retain the first confirmed successful receipt; never guess time.
 select coalesce(jsonb_object_agg(booking_id,event_rooms),'{}'::jsonb),
        coalesce(jsonb_object_agg(booking_id,event_receipts),'{}'::jsonb)
 into rooms,receipts
 from (
   select booking_id,jsonb_object_agg(event_kind,names) as event_rooms,
          jsonb_object_agg(event_kind,entries) as event_receipts from (
     select booking_id,event_kind,jsonb_agg(chat_name order by chat_name) as names,
            jsonb_agg(jsonb_build_object('name',chat_name,'sentAt',sent_at) order by chat_name) as entries
     from (
       select booking_id,event_kind,chat_name,min(updated_at) as sent_at
       from platform_private.line_forward_booking_relay_jobs
       where tenant_id=tenant and booking_id=any(p_bookings) and status='sent'
         and chat_name is not null and not acceptance_only and event_kind in ('created','cancelled')
       group by booking_id,event_kind,chat_name
     ) per_room group by booking_id,event_kind
   ) sent group by booking_id
 ) grouped;
 -- Retain the exact original names contract for clients on the old assets.
 return jsonb_build_object('revision',marker,'rooms',rooms,'receipts',receipts);
end $function$;
REVOKE ALL ON FUNCTION public.platform_root_mobilerun_sent_rooms(p_slug text, p_session_hash text, p_bookings uuid[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.platform_root_mobilerun_sent_rooms(p_slug text, p_session_hash text, p_bookings uuid[]) TO service_role;

CREATE FUNCTION public.platform_mobilerun_activate_shop(p_actor text, p_tenant uuid, p_enabled boolean, p_expected_epoch uuid, p_expected_revision uuid)
 RETURNS boolean
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select platform_private.line_forward_activate_shop_impl(p_actor,p_tenant,p_enabled,p_expected_epoch,p_expected_revision,false)
$function$;
REVOKE ALL ON FUNCTION public.platform_mobilerun_activate_shop(p_actor text, p_tenant uuid, p_enabled boolean, p_expected_epoch uuid, p_expected_revision uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.platform_mobilerun_activate_shop(p_actor text, p_tenant uuid, p_enabled boolean, p_expected_epoch uuid, p_expected_revision uuid) TO service_role;

CREATE TRIGGER line_forward_force_rooms_on_create BEFORE INSERT ON platform_private.line_forward_dispatch_events FOR EACH ROW WHEN ((new.event_kind = 'created'::text)) EXECUTE FUNCTION platform_private.line_forward_snapshot_force_rooms();

CREATE TRIGGER line_forward_quota_reserve_inserted AFTER INSERT ON platform_private.line_forward_booking_relay_jobs REFERENCING NEW TABLE AS quota_inserted_jobs FOR EACH STATEMENT EXECUTE FUNCTION platform_private.line_forward_quota_reserve_inserted();

CREATE TRIGGER line_forward_quota_settle BEFORE UPDATE OF status, failure_reason ON platform_private.line_forward_booking_relay_jobs FOR EACH ROW EXECUTE FUNCTION platform_private.line_forward_quota_settle();

CREATE TRIGGER line_forward_relay_clear_event_payload BEFORE UPDATE OF status ON platform_private.line_forward_booking_relay_jobs FOR EACH ROW EXECUTE FUNCTION platform_private.line_forward_relay_clear_event_payload();

CREATE TRIGGER line_forward_relay_stamp_phase BEFORE UPDATE ON platform_private.line_forward_booking_relay_lanes FOR EACH ROW EXECUTE FUNCTION platform_private.line_forward_relay_stamp_phase();

CREATE TRIGGER line_forward_relay_track_stop_review BEFORE INSERT OR UPDATE OF status, failure_reason ON platform_private.line_forward_booking_relay_jobs FOR EACH ROW EXECUTE FUNCTION platform_private.line_forward_relay_track_stop_review();

CREATE TRIGGER line_forward_device_cycle_start BEFORE UPDATE ON platform_private.line_forward_booking_relay_lanes FOR EACH ROW EXECUTE FUNCTION platform_private.line_forward_device_cycle_start();

CREATE TRIGGER line_forward_reply_reference_on_create BEFORE INSERT ON platform_private.line_forward_dispatch_events FOR EACH ROW EXECUTE FUNCTION platform_private.line_forward_assign_reply_reference();

CREATE TRIGGER line_forward_room_pair_clear BEFORE UPDATE OF status, failure_reason ON platform_private.line_forward_booking_relay_jobs FOR EACH ROW WHEN ((old.pending_room_cancel IS NOT NULL)) EXECUTE FUNCTION platform_private.line_forward_finish_room_pair();

CREATE TRIGGER line_forward_room_pair_finish AFTER UPDATE OF status, failure_reason ON platform_private.line_forward_booking_relay_jobs FOR EACH ROW WHEN (((old.pending_room_cancel IS NOT NULL) AND (new.pending_room_cancel IS NULL))) EXECUTE FUNCTION platform_private.line_forward_finish_room_pair();
