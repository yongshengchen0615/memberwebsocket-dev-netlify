const {test}=require('node:test');const assert=require('node:assert/strict');const {pathToFileURL}=require('node:url');const path=require('node:path');
test('tier preview separates visibility and eligibility across every tier pair',async()=>{
 const {tierVisibility}=await import(pathToFileURL(path.resolve(__dirname,'../supabase/functions/_shared/tier-visibility.ts')));
 const tiers=['general','silver','gold','platinum'];
 for(let current=0;current<4;current++)for(let allowed=0;allowed<4;allowed++)for(const policy of ['eligible_only','higher_preview']){
  const result=tierVisibility([tiers[allowed]],tiers[current],policy);assert.equal(result.tierEligible,current>=allowed);assert.equal(result.visible,current>=allowed||(policy==='higher_preview'&&allowed>current));assert.equal(result.locked,current<allowed);
 }
 for(const unknown of [null,'admin','invalid'])assert.equal(tierVisibility(['platinum'],unknown,'higher_preview').visible,false);
 assert.equal(tierVisibility(['invalid'],'general','higher_preview').visible,false);
 assert.equal(tierVisibility(['silver','platinum'],'gold','eligible_only').tierEligible,true);
 assert.equal(tierVisibility(['silver'],'general','eligible_only').locked,true);
});


test('calendar activity and ticket-linked event inheritance rejects lower tiers',async()=>{
 const {isEligibleTierActivity}=await import(pathToFileURL(path.resolve(__dirname,'../supabase/functions/_shared/activity-eligibility.ts')));
 const tiers=['general','silver','gold','platinum'];
 for(let current=0;current<4;current++)for(let minimum=0;minimum<4;minimum++){
   const required=tiers[minimum],eligible=current>=minimum;
   const event={item_type:'event',status:'active',allowed_tier_keys:[required],starts_on:'2026-11-01',ends_on:'2026-12-31'};
   assert.equal(isEligibleTierActivity(event,tiers[current],'2026-11-26',null,new Map(),new Map(),true),eligible,
     `calendar ${tiers[current]} vs ${required}`);
   event.source_event_ticket_id='source-ticket';
   const sources=new Map([['source-ticket',{status:'active',allowed_tier_keys:[required],starts_on:'2026-11-01',ends_on:'2026-12-31',quota:0}]]);
   assert.equal(isEligibleTierActivity(event,tiers[current],'2026-11-26',null,sources,new Map(),true),eligible,
     `linked ticket ${tiers[current]} vs ${required}`);
 }
});


test('AC-EVENT-PREVIEW-001: unissued higher-tier published campaigns are previewable across every tier',async()=>{
 const {shouldPreviewUnissuedHigherTierTicket:preview}=await import(pathToFileURL(path.resolve(__dirname,'../supabase/functions/_shared/tier-visibility.ts')));
 const tiers=['general','silver','gold','platinum'];
 const base={status:'active',event_ticket_id:'EVT-PUBLIC',starts_on:'2026-11-01',ends_on:'2026-12-31'};
 for(let member=0;member<4;member++)for(let target=0;target<4;target++){
  const row={...base,allowed_tier_keys:[tiers[target]]};
  assert.equal(preview(row,tiers[member],'2026-11-29'),target>member,
   `member=${tiers[member]} campaign=${tiers[target]}`);
 }
});

test('AC-EVENT-PREVIEW-002: no claim is never shown for lower, expired, draft, private or fixed templates',async()=>{
 const {shouldPreviewUnissuedHigherTierTicket:preview}=await import(pathToFileURL(path.resolve(__dirname,'../supabase/functions/_shared/tier-visibility.ts')));
 const row={status:'active',event_ticket_id:'EVT-HIGH',allowed_tier_keys:['gold'],ends_on:'2026-12-31'};
 assert.equal(preview(row,'general','2026-11-29'),true);
 for(const change of [
  {status:'draft'},{status:'paused'},{deleted_at:'2026-11-28'},
  {ends_on:'2026-11-28'},{referral_source_event_ticket_id:'ORIGINAL'},
  {fixed_ticket_template_id:'TEMPLATE'},{event_ticket_id:'FIXED-SAMPLE'},
  {allowed_tier_keys:['general','gold']},{allowed_tier_keys:[]},
 ]){
  assert.equal(preview({...row,...change},'general','2026-11-29'),false,JSON.stringify(change));
 }
 for(const invalid of ['admin',null,undefined]) assert.equal(preview(row,invalid,'2026-11-29'),false);
});

test('AC-EVENT-PREVIEW-003: event bootstrap only previews unclaimed higher-tier campaigns and never enables claiming or redemption',()=>{
 const fs=require('node:fs');
 const api=fs.readFileSync(path.resolve(__dirname,'../supabase/functions/api/index.ts'),'utf8');
 assert.match(api,/if \(!claimRow && !shouldPreviewUnissuedHigherTierTicket\(row,profile\.tierKey,today\)\) return \[\];/);
 assert.match(api,/claimRow \? \(row\.visibility_policy \|\| visibilityPolicy\) : 'higher_preview'/);
 assert.match(api,/canClaim: false,/);
 assert.match(api,/canUse: Boolean\(claim && claim\.status === "available"/);
});

test('AC467: targeted activity uses valid birthday month without changing other eligibility',async()=>{
 const {isEligibleTierActivity:eligible}=await import('../supabase/functions/_shared/activity-eligibility.ts');
 const item={item_type:'event',status:'targeted',audience_type:'birthday_month',audience_month:2,allowed_tier_keys:['gold']};
 for (const birthday of ['02-29','0004-02-29','1996-02-29']) {
   assert.equal(eligible(item,'gold','2025-02-12',birthday),true);
   assert.equal(eligible(item,'general','2025-02-12',birthday),false);
 }
 for (const birthday of [null,'','02','02-30','01-31','1995-02-29','2999-02-28']) {
   assert.equal(eligible(item,'gold','2025-02-12',birthday),false);
 }
 assert.equal(eligible({item_type:'event',status:'active'},'general','2025-02-12',''),true);
});
