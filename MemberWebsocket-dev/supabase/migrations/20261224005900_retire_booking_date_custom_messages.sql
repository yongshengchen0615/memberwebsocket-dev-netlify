-- Retain historical text and compatible cached-client inputs. Only the four
-- actively supported messages may be updated by either root route.
do $patch$
declare d text:=pg_get_functiondef('public.platform_root_merchant_settings_booking_messages(text,text,timestamptz,timestamptz,uuid,text,jsonb)'::regprocedure);
 a text; b text;
begin
 for a,b in values
 ($a$OR NOT p_messages ?& ARRAY['bookingNotice','pendingMessage','reminderMessage','onsiteEditMessage','holidayNotice','outOfRangeNotice']$a$,
  $b$OR NOT p_messages ?& ARRAY['bookingNotice','pendingMessage','reminderMessage','onsiteEditMessage']$b$),
 ($a$       holiday_notice=$1->>'holidayNotice',out_of_range_notice=$1->>'outOfRangeNotice',
$a$,'')
 loop
  if length(d)-length(replace(d,a,''))<>length(a) then
   raise exception 'ROOT_BOOKING_MESSAGE_RETIRE_CONTRACT_CHANGED';
  end if;
  d:=replace(d,a,b);
 end loop;
 execute d;
end $patch$;
notify pgrst,'reload schema';
