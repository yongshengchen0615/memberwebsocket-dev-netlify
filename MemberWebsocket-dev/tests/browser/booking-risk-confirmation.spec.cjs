const {test,expect}=require('playwright/test'),path=require('node:path'),fs=require('node:fs');
const setup=require('../integration/fixtures/booking-event-setup.cjs');
for(const width of [390,1280])test(`AC-RISK-UX-002_005_009_${width} — keyboard confirmation, cancellation and SQL history`,async({page},info)=>{
 const h=await setup({fullPlatform:true});try{
  // Exercise the current scoped restore transaction, not the older event-only rollback.
  const migration=name=>fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations',name),'utf8');
  await h.db.exec(migration('20261205163260_root_merchant_entry_read_only.sql'));
  await h.db.exec(migration('20261205164000_root_merchant_settings_authority.sql').split('-- Use the established narrow root summary')[0]);
  for(const name of ['20261205164210_root_native_workbench_authority.sql','20261205164220_root_native_workbench_handoff.sql'])await h.db.exec(migration(name));
  const techAccess=migration('20261215071500_root_native_booking_technician_edit.sql');
  await h.db.exec(techAccess.slice(techAccess.indexOf('create function platform_private.root_booking_tech_access('),techAccess.indexOf('create function public.',techAccess.indexOf('create function platform_private.root_booking_tech_access('))));
  for(const name of ['20261215220000_root_native_booking_edit_list.sql','20261221000000_root_native_booking_no_show.sql','20261223061000_booking_no_show_start_boundary.sql','20261223070400_booking_no_show_restore.sql'])await h.db.exec(migration(name));
  const {helpers}=require('../integration/fixtures/booking-risk-cases.cjs'),x=await helpers(h);
  await x.enable();await x.save({threshold_count:1});const booking=await x.past(await h.make());await x.mark(booking);
  const before=(await x.risk('get')).restrictions[0];
  await page.setViewportSize({width,height:900});
  await page.setContent('<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="bookingPanel"><main></main></div></html>');
  await page.addStyleTag({path:path.resolve(__dirname,'../../admin/booking-panel.css')});
  await page.addScriptTag({path:path.resolve(__dirname,'../../admin/booking-risk.js')});
  await page.exposeFunction('riskRequest',(action,body)=>x.risk(action,body.policy||body));
  await page.evaluate(data=>window.BookingRiskSettings.mount(document.querySelector('main'),{data,request:window.riskRequest}),await x.risk('get'));
  await expect(page.getByText('限制：'+before.id+'；來源預約：'+booking,{exact:true})).toBeVisible();
  const reason=page.getByLabel('撤銷／解除原因（必填）'),revoke=page.getByRole('button',{name:'撤銷誤判',exact:true});
  await reason.fill('合成誤判核對');
  page.once('dialog',async d=>{expect(d.message()).toContain(booking);expect(d.message()).toContain('QA-NOTIFY');expect(d.message()).toContain('合成誤判核對');await d.dismiss();});
  await revoke.focus();await page.keyboard.press('Enter');
  await expect(revoke).toBeFocused();await expect(reason).toHaveValue('合成誤判核對');expect((await x.status()).restricted).toBe(true);
  page.once('dialog',d=>d.accept());await page.keyboard.press('Enter');
  await expect(page.getByRole('status')).toContainText('已撤銷');await expect(page.getByRole('status')).toBeFocused();
  expect((await x.status()).restricted).toBe(false);expect((await h.q('select status from S.bookings where id=$1',[booking]))[0].status).toBe('confirmed');
  const after=await x.risk('get');expect(after.events[0].revoke_reason).toBe('合成誤判核對');expect(after.restrictions[0].policy_snapshot).toEqual(before.policy_snapshot);expect(after.restrictions[0].ends_at).toBe(before.ends_at);
  expect((await h.q("select count(*)::int n from S.booking_audit_events where action='BOOKING_RISK_REVOKE'"))[0].n).toBe(1);
  await page.getByLabel('啟用限制',{exact:true}).uncheck();page.once('dialog',async d=>{expect(d.message()).toContain('紀錄不刪除');await d.dismiss();});
  await page.getByRole('button',{name:'儲存政策'}).click();expect((await x.risk('get')).policy.enabled).toBe(true);
  await expect(page.getByLabel('啟用限制',{exact:true})).not.toBeChecked();await expect(page.getByRole('button',{name:'儲存政策'})).toBeFocused();
  page.once('dialog',d=>d.accept());await page.keyboard.press('Enter');await expect(page.getByRole('status')).toContainText('政策已儲存');
  expect((await x.risk('get')).policy.enabled).toBe(false);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await info.attach('risk-policy-history-'+width,{body:await page.screenshot({fullPage:true}),contentType:'image/png'});
 }finally{await h.db.close();}
});
