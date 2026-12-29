'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict'), fs=require('node:fs'), path=require('node:path');
const {stripTypeScriptTypes}=require('node:module');
const vm=require('node:vm');
const read=(p)=>fs.readFileSync(path.join(__dirname,'..',p),'utf8');
const sql=read('supabase/migrations/20261130062000_tier_min_online_booking_days.sql');
const admin=read('admin/app.js'), html=read('admin/index.html');
const api=read('supabase/functions/api/index.ts');
const memberProfileApi=read('supabase/functions/member-profile-api/index.ts');
const booking=read('supabase/functions/booking-api/index.ts');
const calendar=read('supabase/functions/booking-calendar-api/index.ts');
const group=read('supabase/functions/booking-group-api/index.ts');
const slots=read('supabase/functions/booking-group-slots-api/index.ts');
function extract(src,name){
 const start=src.indexOf('async function '+name+'(');
 assert.ok(start>=0,'actual function '+name);
 const body=src.slice(start);
 let level=0,begin=body.indexOf('{');
 // Find the first body brace, after optional return type.
 const pattern=new RegExp('async function '+name+'\\([^)]*\\)[\\s\\S]*?\\{');
 const match=pattern.exec(src.slice(start));assert.ok(match,'locate '+name);
 // Real function body uses TypeScript return type objects; find start by searching next newline following signature.
 let offset=start+match[0].length-1;
 // Prefer precise first line ending with body open brace; works for the two selected signatures.
 const opening=src.indexOf(' {',start);
 if(opening<start)throw Error('no brace');
 offset=opening+1;
 let i=offset;
 for(;i<src.length;i++){if(src[i]==='{')level++; else if(src[i]==='}'){level--;if(level===0)break;}}
 return stripTypeScriptTypes(src.slice(start,i+1));
}
test('AC-001: nullable member-tier minimum, explicit 0 and 4 independent editor controls',()=>{
 for(const tier of ['general','silver','gold','platinum'])
   assert.match(html,new RegExp('data-tier-key="'+tier+'" data-tier-perk="minOnlineBookingDays"'));
 assert.match(admin,/minimum\.value\.trim\(\) !== '' \? Number\(minimum\.value\) : null/);
 assert.match(admin,/setting\.minOnlineBookingDays == null \? ''/);
 assert.match(api,/minOnlineBookingDays: row\.min_online_booking_days == null \? null/);
 assert.match(sql,/min_online_booking_days BETWEEN 0 AND 365/);
 assert.match(memberProfileApi,/min_online_booking_days: row\.min_online_booking_days == null \? null : Number\(row\.min_online_booking_days\)/);
 assert.match(sql,/CASE WHEN item \? 'minOnlineBookingDays'/);
});
test('AC-002: same member tier minimum used in calendar, single booking, group and slots',()=>{
 assert.match(booking,/privileges\.minOnlineBookingDays != null/);
 assert.match(calendar,/tierResult\.data\?\.minOnlineBookingDays == null/);
 assert.match(group,/memberBookingConfig\(s,m\)/);
 assert.match(slots,/tier\.minOnlineBookingDays == null/);
 assert.match(sql,/v_min_days:=coalesce\(v_tier_min_days,v_settings\.min_advance_days,0\)/);
 assert.match(sql,/new\.request_id,''\) LIKE 'BOOK-%%'/);
});
test('AC-003: independent max constraint still rejects empty windows rather than unlimited',()=>{
 assert.match(read('booking/calendar-flow.js'),/state\.maxAdvanceDays = maxAdvanceDays;/);
 assert.match(sql,/v_max_days:=coalesce\(v_tier_days,v_settings\.max_advance_days,0\)/);
 assert.match(sql,/BOOKING_TOO_EARLY/);
 assert.match(sql,/BOOKING_TOO_FAR/);
});
test('AC-004: admin CAS/audit, service-only RPC, tenant isolation and provisioning survive',()=>{
 assert.match(sql,/PERFORM %1\$I\.save_tier_settings\(p_actor_line_user_id,p_settings\)/);
 assert.match(sql,/FOR scope_name IN/);
 assert.match(sql,/REVOKE ALL ON FUNCTION/);
 assert.match(sql,/business_templates/);
 assert.match(sql,/pg_get_functiondef/);
});
test('AC-005: monthly preview hides inherit and shows explicitly configured 0',()=>{
 assert.match(read('supabase/functions/_shared/monthly-tier-benefits.mjs'),/min_online_booking_days == null \? null/);
 assert.match(read('member/monthly-tier-benefits.js'),/label === '最少提前預約'/);
});
test('AC-006: memberBookingSettings applies tier override to actual booking settings without allowing client-supplied tier',async()=>{
 const begin=booking.indexOf('async function memberBookingSettings(');
 const end=booking.indexOf('\n}\n',begin)+2;
 assert.ok(begin>0&&end>begin);
 const callable=vm.runInNewContext(stripTypeScriptTypes(booking.slice(begin,end))+'\nmemberBookingSettings',{
   Promise,Number,bookingSettings:async()=>({min_advance_days:7,max_advance_days:30}),
   bookingTierPrivileges:async()=>({minOnlineBookingDays:0,maxOnlineBookingDays:14})
 });
 const active=await callable({}, {id:'member-A'});
 assert.equal(active.settings.min_advance_days,0);
 assert.equal(active.settings.max_advance_days,14);
 const inherit=vm.runInNewContext(stripTypeScriptTypes(booking.slice(begin,end))+'\nmemberBookingSettings',{
   Promise,Number,bookingSettings:async()=>({min_advance_days:7,max_advance_days:30}),
   bookingTierPrivileges:async()=>({minOnlineBookingDays:null,maxOnlineBookingDays:0})
 });
 const fallback=await inherit({}, {id:'member-A'});
 assert.equal(fallback.settings.min_advance_days,7);
 assert.equal(fallback.settings.max_advance_days,30);
});

test('legacy single-member settings respect only a stored optional-primary preference while retaining tier bounds',async()=>{
 const begin=booking.indexOf('async function memberBookingSettings('),end=booking.indexOf('\n}\n',begin)+2;
 const {memberBookingPrimarySettings}=await import('../supabase/functions/_shared/member-booking-technician-policy.mjs');
 const cfg={primary_technician_id:'10000000-0000-4000-8000-000000000001',require_primary_technician:true,min_advance_days:7,max_advance_days:30};
 const callable=vm.runInNewContext(stripTypeScriptTypes(booking.slice(begin,end))+'\nmemberBookingSettings',{
  Promise,Number,bookingSettings:async()=>cfg,bookingTierPrivileges:async()=>({minOnlineBookingDays:0,maxOnlineBookingDays:14}),memberBookingPrimarySettings});
 const optional=await callable({}, {id:'member-A',booking_require_primary_technician:false});
 assert.equal(optional.settings.require_primary_technician,false);assert.equal(optional.settings.primary_technician_id,cfg.primary_technician_id);
 assert.equal(optional.settings.min_advance_days,0);assert.equal(optional.settings.max_advance_days,14);
 const forged=await callable({}, {id:'member-B',requirePrimaryTechnician:false});
 assert.equal(forged.settings.require_primary_technician,true);assert.equal(cfg.require_primary_technician,true);
});
