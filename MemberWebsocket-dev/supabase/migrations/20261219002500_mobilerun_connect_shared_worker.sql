-- Existing TEST endpoint and secret; no tenant or booking in the request.
create or replace function platform_private.mobilerun_relay_tick_when_needed()
returns void language plpgsql security definer set search_path='' as $$
declare worker_secret text;
begin
 if public.mobilerun_relay_next_tenant() is null then return;end if;
 select decrypted_secret into worker_secret from vault.decrypted_secrets where name='mobilerun_relay_worker_secret';
 if worker_secret is null then return;end if;
 perform net.http_post(
  url:='https://bmwhojszsnxliekkhrka.supabase.co/functions/v1/mobilerun-booking-relay',
  body:='{}'::jsonb,
  headers:=jsonb_build_object('content-type','application/json','x-relay-worker',worker_secret),
  timeout_milliseconds:=35000
 );
end $$;
