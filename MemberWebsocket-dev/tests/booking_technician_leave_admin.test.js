const {test}=require('node:test');
const assert=require('node:assert/strict');
const source=path=>require('node:fs').readFileSync(require('node:path').resolve(__dirname,'..',path),'utf8');

test('admin technician leave calendar is a booking-only, scoped and bounded read after admin authorization',async()=>{
 const action='admin.booking.technician-leave.calendar';
 const {actionFeatures,assertBusinessAction}=await import('../supabase/functions/_shared/business-policy.mjs');
 assert.deepEqual(actionFeatures(action),['booking']);
 const tenant={status:'active',runtime_schema:'business_'+'1'.repeat(32),expires_at:'2099-01-01T00:00:00Z'};
 assert.throws(()=>assertBusinessAction({...tenant,features:{calendar:true,booking:false}},action),error=>error.code==='FEATURE_DISABLED');
 assert.doesNotThrow(()=>assertBusinessAction({...tenant,features:{calendar:false,booking:true}},action));
 assert.throws(()=>assertBusinessAction({...tenant,features:{booking:true,technician:false}},action),error=>error.code==='FEATURE_DISABLED');
 const edge=source('supabase/functions/booking-admin-api/index.ts');
 const leave=edge.slice(edge.indexOf('async function technicianLeaveCalendar'),edge.indexOf('async function route'));
 assert.match(leave,/end - start > 365 \* 86_400_000/);
 assert.match(leave,/date\.toISOString\(\)\.slice\(0, 10\) === text/);
 assert.match(leave,/if \(!body\.business\) return \{ technicianLeaves: \[\] \}/);
 assert.match(leave,/supabase\.rpc\(primaryOnly[\s\S]*platform_admin_booking_primary_technician_leave_calendar[\s\S]*platform_admin_booking_technician_leave_calendar/);
 assert.doesNotMatch(leave,/p_tenant_id|reason|lineUserId|recipient/i);
 const router=source('supabase/functions/_shared/business-runtime.ts');
 assert.match(router,/calendarIdentityOnly=name==='booking-admin-api'&&action==='admin.booking.technician-leave.calendar'/);
 assert.match(edge,/await authorizeAdmin\(supabase, identity\);\s*await consumeRateLimit\(supabase, identity, !\["admin.booking.manage.bootstrap", "admin.booking.price.catalog", "admin.booking.technician-leave.calendar", "admin.booking.legacy-closures.list", "admin.booking.member-technicians.get"\].includes\(action\)\);\s*const data = await route/);
});

test('technician leave is a separate read-only calendar; booking rows stay independent',()=>{
 const app=source('admin/app.js'),navigation=source('admin/calendar-navigation.js');
 assert.match(app,/technicianLeaveCalendarRequest === stateRequest && state\.idToken === token && state\.config\?\.business === business/);
 assert.match(app,/if \(existing && \(!reload \|\| existing\.status === 'loading'\)\)/);
 assert.match(app,/if \(target\.closest\('\[data-calendar-technician-leave\]'\)\) return;/);
 assert.match(navigation,/ui\.scope === 'technician' \|\| ui\.scope === 'booking'/);
 assert.match(app,/allowsTechnicianCalendar\?\.\(business\) === true/);
 const booking = app.slice(app.indexOf('  function renderBookingOverviewCalendar('),app.indexOf('  function handleScopedCalendarClick('));
 assert.match(booking,/technicianLeaves: primaryLeaveCalendarRows/);
 assert.match(app,/data\?\.scope === 'primary'/);
 assert.doesNotMatch(app,/bookingStoreHolidayCreate|openCalendarDateEditor\(date, bookingDate/);
 assert.match(navigation,/if \(scope === 'activity' \|\| scope === 'ticket'\) toolbar\.prepend\(createArea\)/);
 assert.match(navigation,/entries\.append\(node\('li', '', leave\.displayName\)\)/);
});
