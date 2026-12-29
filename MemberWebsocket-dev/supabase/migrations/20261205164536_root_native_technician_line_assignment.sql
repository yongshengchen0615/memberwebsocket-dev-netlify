-- Keep the original native review read (session / tenant / feature checks).
-- Mirror the merchant eligible-account projection without granting a new RPC.
do $patch$
declare
 f text;
 old_return constant text := $old$'applications',applications,'technicians',sources,'reviewServices',services);$old$;
 new_return constant text := $new$'applications',applications,'technicians',sources,'reviewServices',services,
   'rosterLineAccounts',coalesce((
   select jsonb_agg(jsonb_build_object('id',acct.id,
    'displayName',case when btrim(acct.display_name) ~* '^U[0-9a-f]{32}$' then null else acct.display_name end,
    'technicianId',acct.technician_id,'assignable',acct.technician_id is null) order by acct.display_name,acct.id)
   from platform_private.technician_applications acct where acct.tenant_id=t.id and
    (acct.technician_id is not null or (cfg->'enabled'='true'::jsonb and acct.status='approved'
     and acct.login_channel_id=cfg->>'loginChannelId' and acct.proof_channel_id=cfg->>'messagingChannelId'
     and acct.proof_revision::text=cfg->>'identityRevision'))
  ),'[]'::jsonb));$new$;
begin
 select pg_get_functiondef('public.platform_root_native_technician_review_read(text,text)'::regprocedure) into strict f;
 if (length(f)-length(replace(f,old_return,'')))/length(old_return)<>1
 then raise exception 'ROOT_TECHNICIAN_ROSTER_PROJECTION_BASE_MISMATCH'; end if;
 execute replace(f,old_return,new_return);
end
$patch$;
