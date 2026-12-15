-- Reuse the private, empty desk invalidation signal for per-view changes.
-- Notify-only staff do not get booking view signals.
do $frontdesk_booking_view_invalidation$
declare d text; a constant text:=$a$is not distinct from (old.status,old.permission_mode,old.access_revoked_before)
   then return null; end if;$a$;
begin
 select pg_get_functiondef('platform_private.frontdesk_access_invalidate()'::regprocedure) into strict d;
 if length(d)-length(replace(d,a,''))<>length(a) then
  raise exception 'FRONTDESK_VIEW_INVALIDATION_DRIFT';
 end if;
 execute replace(d,a,$b$is not distinct from (old.status,old.permission_mode,old.access_revoked_before)
    and (not review_hint or (new.allow_confirmed_bookings,new.allow_modification_review)
      is not distinct from (old.allow_confirmed_bookings,old.allow_modification_review))
   then return null; end if;$b$);
end $frontdesk_booking_view_invalidation$;
drop trigger frontdesk_staff_access_invalidation on platform_private.frontdesk_staff;
create trigger frontdesk_staff_access_invalidation
 after update of status,permission_mode,access_revoked_before,allow_confirmed_bookings,allow_modification_review
 or delete on platform_private.frontdesk_staff
 for each row execute function platform_private.frontdesk_access_invalidate();
