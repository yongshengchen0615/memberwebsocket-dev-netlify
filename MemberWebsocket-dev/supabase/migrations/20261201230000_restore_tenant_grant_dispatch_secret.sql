-- Recover tenant grant-message dispatch authentication after an isolated environment reset.
-- Do not re-enable legacy public cron jobs: platform-business-runtime owns tenant dispatch.
-- Existing secrets and in-flight notification identifiers must remain unchanged.
do $restore_grant_dispatch_secret$
begin
  if to_regclass('vault.secrets') is null
     or to_regclass('vault.decrypted_secrets') is null then
    raise exception 'GRANT_DISPATCH_VAULT_UNAVAILABLE';
  end if;

  if exists (
    select 1 from vault.secrets
    where name = 'GRANT_MESSAGE_DISPATCH_SECRET'
  ) then
    -- Never rotate a previously issued key: concurrent dispatchers could still use it.
    if not exists (
      select 1 from vault.decrypted_secrets
      where name = 'GRANT_MESSAGE_DISPATCH_SECRET'
        and length(coalesce(decrypted_secret, '')) >= 32
    ) then
      raise exception 'GRANT_DISPATCH_SECRET_INVALID';
    end if;
  else
    -- Server-side generated entropy; only the encrypted Vault value is persisted.
    perform vault.create_secret(
      encode(extensions.gen_random_bytes(32), 'hex'),
      'GRANT_MESSAGE_DISPATCH_SECRET',
      'Internal tenant scheduled grant-message dispatch authentication'
    );
  end if;

  if not exists (
    select 1 from vault.decrypted_secrets
    where name = 'GRANT_MESSAGE_DISPATCH_SECRET'
      and length(coalesce(decrypted_secret, '')) >= 32
  ) then
    raise exception 'GRANT_DISPATCH_SECRET_RESTORE_FAILED';
  end if;
end;
$restore_grant_dispatch_secret$;
