-- Fix merchant approval 503 caused by stale business-v1 snapshot.
-- This migration changes only the fresh-tenant provisioner and its template;
-- it does not approve pending applications, alter existing tenants, or change
-- granted feature flags. Keep all other unscoped references fail-closed.

create or replace function platform_private.business_template_function_is_scoped(
  p_name text, p_sql text
) returns boolean
language plpgsql immutable
set search_path = ''
as $scope$
declare checked text := p_sql;
begin
  -- notice_enqueue is a SECURITY DEFINER trigger. These four exact call sites
  -- pass the database-supplied TG_TABLE_SCHEMA, not a client-supplied schema.
  -- The referenced helpers independently enforce the business_<uuid> format
  -- and existence of an attached tenant before reading that schema.
  if p_name = 'notice_enqueue' then
    checked := replace(checked,
      'platform_private.admin_paired_walkin_source(TG_TABLE_SCHEMA,to_jsonb(NEW))', '');
    checked := replace(checked,
      'platform_private.frontdesk_paired_phone_source(TG_TABLE_SCHEMA,to_jsonb(NEW))', '');
    checked := replace(checked,
      'platform_private.frontdesk_review_kind(TG_TABLE_SCHEMA,NEW.id,''confirmed'')', '');
    checked := replace(checked,
      'platform_private.frontdesk_review_kind(TG_TABLE_SCHEMA,NEW.id,''rejected'')', '');
  end if;
  return checked is not null
    and checked !~ '\m(public|platform_private|line_config|vault|cron)\.';
end
$scope$;

revoke all on function platform_private.business_template_function_is_scoped(text,text)
  from public, anon, authenticated;
grant execute on function platform_private.business_template_function_is_scoped(text,text)
  to service_role;

do $patch_provision$
declare
  definition text;
  old_scope constant text := $line$if q ~ '\m(public|platform_private|line_config|vault|cron)\.' then raise exception 'UNSCOPED_BUSINESS_FUNCTION: %',fn; end if;$line$;
  new_scope constant text := $line$if not platform_private.business_template_function_is_scoped(fn,q) then raise exception 'UNSCOPED_BUSINESS_FUNCTION: %',fn; end if;$line$;
  old_defaults constant text := $line$for col in select value from jsonb_array_elements(obj->'columns') where value->>'default' is not null and value->>'generated'='' loop$line$;
  new_defaults constant text := $line$for col in select value from jsonb_array_elements(obj->'columns') where value->>'default' is not null and btrim(value->>'default')<>'' and value->>'generated'='' loop$line$;
begin
  definition := pg_get_functiondef('public.platform_provision_business_base_20261021(uuid)'::regprocedure);
  if definition is null then raise exception 'PLATFORM_PROVISION_FUNCTION_MISSING'; end if;

  if strpos(definition, old_scope)>0 then
    definition := replace(definition, old_scope, new_scope);
  elsif strpos(definition, new_scope)=0 then
    raise exception 'PLATFORM_PROVISION_SCOPE_CONTRACT_CHANGED';
  end if;

  -- The legacy template stores "no DEFAULT" as "" (e.g. the member LINE
  -- picture URL). Executing ALTER COLUMN ... SET DEFAULT <empty> is invalid.
  if strpos(definition, old_defaults)>0 then
    definition := replace(definition, old_defaults, new_defaults);
  elsif strpos(definition, new_defaults)=0 then
    raise exception 'PLATFORM_PROVISION_DEFAULT_CONTRACT_CHANGED';
  end if;
  execute definition;
end
$patch_provision$;

do $patch_notice_template$
declare
  function_index text;
  definition text;
  original constant text :=
    'platform_private.admin_paired_walkin_source(TG_TABLE_SCHEMA,to_jsonb(NEW)) is not null';
  replacement constant text :=
    '(platform_private.frontdesk_paired_phone_source(TG_TABLE_SCHEMA,to_jsonb(NEW)) is not null or platform_private.admin_paired_walkin_source(TG_TABLE_SCHEMA,to_jsonb(NEW)) is not null)';
begin
  select (f.ordinality-1)::text, f.value->>'definition'
    into strict function_index, definition
  from platform_private.business_templates b
  cross join lateral jsonb_array_elements(b.snapshot->'functions')
    with ordinality as f(value,ordinality)
  where b.version='business-v1-20261019'
    and f.value->>'name'='notice_enqueue';

  if position('frontdesk_paired_phone_source(TG_TABLE_SCHEMA' in definition)=0 then
    if (length(definition)-length(replace(definition,original,'')))
       /length(original) <> 1 then
      raise exception 'PLATFORM_NOTICE_TEMPLATE_CONTRACT_CHANGED';
    end if;
    update platform_private.business_templates
       set snapshot=jsonb_set(snapshot,
         array['functions',function_index,'definition'],
         to_jsonb(replace(definition,original,replacement)))
     where version='business-v1-20261019';
  end if;

  if not platform_private.business_template_function_is_scoped(
      'notice_enqueue', platform_private.business_sql(
      (select f->>'definition'
       from platform_private.business_templates b
       cross join lateral jsonb_array_elements(b.snapshot->'functions') f
       where b.version='business-v1-20261019'
         and f->>'name'='notice_enqueue'),
      'business_00000000000000000000000000000000')) then
    raise exception 'PLATFORM_NOTICE_TEMPLATE_SCOPE_INVALID';
  end if;
  if platform_private.business_template_function_is_scoped(
      'notice_enqueue','platform_private.super_admins') then
    raise exception 'PLATFORM_TEMPLATE_SCOPE_BYPASS';
  end if;
end
$patch_notice_template$;
