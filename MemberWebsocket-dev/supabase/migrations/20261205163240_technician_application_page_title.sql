-- Carry the tenant's existing public-facing title text to the apply response
-- without adding a lookup or changing the logged-in LINE identity/route.
do $title$
declare
 d text;
 a constant text:=$a$'tenantId',t.id,'name',t.name,'enabled',$a$;
 b constant text:=$b$'tenantId',t.id,'name',t.name,'applicationPageTitle',t.site_title,'enabled',$b$;
begin
 select pg_get_functiondef('public.platform_technician_public(text)'::regprocedure) into strict d;
 if length(d)-length(replace(d,a,''))<>length(a)
 then raise exception 'TECHNICIAN_APPLICATION_TITLE_CONTRACT_CHANGED';end if;
 execute replace(d,a,b);
end $title$;
notify pgrst,'reload schema';
