-- Shared, server-only SMS reservation across every merchant schema.
-- Store hashed LINE principals and destinations only (never raw phone / OTP).
-- A reservation is counted even if the provider times out: a timeout may have sent SMS.
CREATE TABLE IF NOT EXISTS public.phone_sms_cooldowns (
  principal_hash text PRIMARY KEY CHECK (principal_hash ~ '^[a-f0-9]{64}$'),
  window_started_at timestamptz NOT NULL,
  send_count integer NOT NULL CHECK (send_count BETWEEN 1 AND 6),
  next_allowed_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS phone_sms_cooldowns_window_idx
  ON public.phone_sms_cooldowns (window_started_at);
ALTER TABLE public.phone_sms_cooldowns ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.phone_sms_cooldowns FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.phone_sms_cooldowns TO service_role;

CREATE OR REPLACE FUNCTION public.reserve_phone_sms_cooldown(
  p_member_hash text,
  p_destination_hash text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $body$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_key text;
  v_window timestamptz;
  v_count integer;
  v_next timestamptz;
  v_wait integer := 0;
  v_delay integer;
  v_max_delay integer := 0;
BEGIN
  IF p_member_hash IS NULL OR p_member_hash !~ '^[a-f0-9]{64}$'
    OR p_destination_hash IS NULL OR p_destination_hash !~ '^[a-f0-9]{64}$'
    OR p_member_hash = p_destination_hash
  THEN RAISE EXCEPTION 'INVALID_SMS_COOLDOWN_PRINCIPALS'; END IF;

  -- Lock BOTH principals in deterministic order so simultaneous sends for
  -- the same phone (even across LINE accounts/merchants) cannot pass together.
  FOR v_key IN
    SELECT principal FROM unnest(ARRAY[p_member_hash, p_destination_hash]) AS t(principal)
    ORDER BY principal
  LOOP
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('phone-sms:' || v_key, 0));
  END LOOP;

  FOR v_key IN
    SELECT principal FROM unnest(ARRAY[p_member_hash, p_destination_hash]) AS t(principal)
  LOOP
    SELECT c.window_started_at, c.send_count, c.next_allowed_at
      INTO v_window, v_count, v_next
      FROM public.phone_sms_cooldowns c WHERE c.principal_hash = v_key FOR UPDATE;
    IF FOUND AND v_window > v_now - interval '24 hours' THEN
      IF v_next > v_now THEN
        v_wait := greatest(v_wait, ceil(extract(epoch FROM v_next - v_now))::integer);
      END IF;
      IF v_count >= 6 THEN
        v_wait := greatest(v_wait, ceil(extract(epoch FROM v_window + interval '24 hours' - v_now))::integer);
      END IF;
    END IF;
  END LOOP;

  IF v_wait > 0 THEN
    RETURN jsonb_build_object('allowed', false, 'retryAfterSeconds', v_wait);
  END IF;

  FOR v_key IN
    SELECT principal FROM unnest(ARRAY[p_member_hash, p_destination_hash]) AS t(principal)
  LOOP
    SELECT c.window_started_at, c.send_count INTO v_window, v_count
      FROM public.phone_sms_cooldowns c WHERE c.principal_hash = v_key FOR UPDATE;
    IF NOT FOUND OR v_window <= v_now - interval '24 hours' THEN
      v_window := v_now;
      v_count := 0;
    END IF;
    v_delay := least(1800, 120 * power(2, least(v_count, 5))::integer);
    v_max_delay := greatest(v_max_delay, v_delay);
    INSERT INTO public.phone_sms_cooldowns
      (principal_hash, window_started_at, send_count, next_allowed_at)
    VALUES (v_key, v_window, v_count + 1, v_now + make_interval(secs => v_delay))
    ON CONFLICT (principal_hash) DO UPDATE SET
      window_started_at = excluded.window_started_at,
      send_count = excluded.send_count,
      next_allowed_at = excluded.next_allowed_at;
  END LOOP;

  -- Low-frequency housekeeping, indexed by window_started_at.
  DELETE FROM public.phone_sms_cooldowns
    WHERE window_started_at < v_now - interval '48 hours';
  RETURN jsonb_build_object('allowed', true, 'retryAfterSeconds', v_max_delay);
END;
$body$;

REVOKE ALL ON FUNCTION public.reserve_phone_sms_cooldown(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_phone_sms_cooldown(text, text) TO service_role;
COMMENT ON FUNCTION public.reserve_phone_sms_cooldown(text,text) IS
  'Service-only atomic OTP SMS send reservation: 2/4/8/16/30 minute cooldown, max 6 per 24 hours per member AND destination.';
