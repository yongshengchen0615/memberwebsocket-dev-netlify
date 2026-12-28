// AC-456-05. Local Chromium only. Use the existing tests/browser Playwright install.
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {chromium} = require('playwright');
const {fixture, startFixture, transport} = require('../admin-fixture.cjs');

const styles = {
  forest:'#17352e', midnight:'#1a2340', ocean:'#0d3b4c', sunset:'#54261f', lavender:'#33264d',
  rose:'#501d32', gold:'#45320e', platinum:'#38414e', mint:'#1e4039', cherry:'#4a1721',
};
const saved = {general:'sunset', silver:'ocean', gold:'gold', platinum:'platinum'};

// Same native admin entry as platform-access.spec.cjs. Substitute only the
// synthetic platform session, configuration and responses. No remote requests.
async function nativeAdmin(page, host, model) {
  const business = 'fixture-merchant';
  const features = {membership:true, points:false, events:false, calendar:false};
  const html = readFileSync(join(__dirname,'../../../admin/index.html'),'utf8')
    .replace(/<(?:link|script)\b[^>]*(?:src|href)="https:[^>]*>(?:<\/script>)?/gi,'');
  await page.addInitScript(business => {
    if (!new URL(location.href).searchParams.has('platformWorkbench')) return;
    sessionStorage.setItem('platform-native-workbench-session-v1', JSON.stringify({
      business, surface:'admin', prepareFeatures:true, session:'d'.repeat(64),
      sessionExpiresAt:new Date(Date.now()+120000).toISOString(),
    }));
  }, business);
  await page.route(host.base+'/admin/?business=*', r=>r.fulfill({contentType:'text/html',body:html}));
  await page.route(host.base+'/config/config.json*', r=>r.fulfill({json:{
    supabaseUrl:'https://fixture.supabase.co',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',
    supabasePublishableKey:'sb_publishable_fixture',adminLiffId:'2010791619-admin',
  }}));
  await page.route('https://fixture.supabase.co/functions/v1/**',async route=>{
    const {action,...p}=route.request().postDataJSON();
    const respond=data=>route.fulfill({headers:{'Access-Control-Allow-Origin':host.base},json:{ok:true,data}});
    if(action==='platform.business.public')return respond({business,name:'測試商家',features});
    if(action==='platform.admin-login.public')return respond({adminLiffId:'2010791619-admin',version:1});
    if(p.workbenchSession!=='d'.repeat(64)||p.business!==business||p.surface!=='admin'||'idToken' in p){
      model.unexpected.push(action);
      return route.abort();
    }
    if(action==='admin.sync.status')return respond({revision:'stable'});
    if(action==='platform.client-display.get')return respond({authorization:'platform-root',permissions:{clientPageTitle:true},
      tenant:{slug:business,name:'測試商家',features,version:1,clientVersionVisibility:{},clientVersionFeatures:['membership']}});
    if(action==='platform.native-line.get')return respond({authorization:'platform-root',permissions:{memberLineSettings:true},
      tenant:{slug:business,name:'測試商家',features,version:1,status:'active',expired:false}});
    const data=await transport(model,action,p);
    if(action==='admin.bootstrap')Object.assign(data,{
      authorization:'platform-root', role:'總管理員', syncRevision:'stable', features,
      business:{slug:business,name:'測試商家'}, entitlements:model.entitlements||{membershipTierEnabled:true,membershipTiers:Object.keys(saved)},
    });
    return respond(data);
  });
  return host.base+'/admin/?business='+business+'&platformWorkbench=1&prepareFeatures=1';
}

// Measure computed color over the effective surface, including translucent
// backgrounds. The miniature is a separate sibling, never the text backdrop.
function measure(disabledOnly=false) {
  const rgba = css => css.match(/[\d.]+/g).map(Number);
  const over = ([r,g,b,a=1], bg) => [r,g,b].map((v,i)=>a*v+(1-a)*bg[i]);
  const surface = el => {
    const s=getComputedStyle(el);
    if(s.backgroundImage!=='none')throw Error('Unexpected background behind text');
    const bg=rgba(s.backgroundColor);
    return bg.length===3 ? bg : over(bg,surface(el.parentElement));
  };
  const luminance = rgb => rgb.reduce((sum,x,i)=>{
    const v=x/255;
    return sum+[.2126,.7152,.0722][i]*(v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
  },0);
  const ratio = (color,bg) => {
    const a=luminance(over(rgba(color),bg)), b=luminance(bg);
    return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
  };
  const text = el => ratio(getComputedStyle(el).color,surface(el));
  const rows=[];
  for(const select of document.querySelectorAll('[data-tier-style-select]')){
    if(disabledOnly){
      if(select.disabled)rows.push(text(select));
      continue;
    }
    const tier=select.dataset.tierStyleSelect;
    const preview=select.parentElement.querySelector('[data-tier-style-preview="'+tier+'"]');
    const title=preview.querySelector('small'),name=preview.querySelector('strong');
    const thumb=preview.querySelector('.style-thumbnail');
    const adjacent=surface(select.parentElement);
    select.blur();
    const border=ratio(getComputedStyle(select).borderTopColor,adjacent);
    select.focus();
    const css=getComputedStyle(select);
    const focus=select.matches(':focus-visible')&&css.outlineStyle!=='none'&&parseFloat(css.outlineWidth)>=2 ?
      ratio(css.outlineColor,adjacent):0;
    for(const option of select.options){
      select.value=option.value;
      select.dispatchEvent(new Event('change',{bubbles:true}));
      if(preview.dataset.style!==option.value||name.textContent!==option.textContent||
         preview.getAttribute('aria-label')!==title.textContent+'：'+name.textContent)throw Error('Stale preview '+tier);
      for(const node of [title,name,thumb,select]){
        const rect=node.getBoundingClientRect();
        if(!rect.width||!rect.height||rect.left<0||rect.right>innerWidth+1||(node!==thumb&&node.scrollWidth>node.clientWidth+1))
          throw Error('Clipped '+tier+' '+node.tagName+' '+innerWidth);
      }
      const thumbnail='#'+rgba(getComputedStyle(thumb).backgroundColor).map(v=>v.toString(16).padStart(2,'0')).join('');
      rows.push({tier,style:option.value,thumbnail,title:text(title),name:text(name),selected:text(select),border,focus});
    }
  }
  return rows;
}

async function check(browser,host,role,theme) {
  const page=await browser.newPage({colorScheme:theme,viewport:{width:390,height:900},serviceWorkers:'block'});
  const errors=[],model=fixture(),run=role+'-'+theme;
  host.sessions.set(run,model);
  page.setDefaultTimeout(5000);
  page.on('dialog',d=>d.accept());
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*', r=>new URL(r.request().url()).origin===host.base?r.continue():r.abort());
  const url=role==='root'?await nativeAdmin(page,host,model):host.base+'/admin/?run='+run;
  try {
    await page.goto(url);
    await page.click('#memberTierSettingsTab');
    if(role==='root')assert.equal(await page.textContent('#roleLabel'),'總管理員');
    assert.equal(await page.getAttribute('html','data-theme'),theme);
    const rows=[];
    for(const width of [390,320,768,1280]){
      await page.setViewportSize({width,height:900});
      await page.keyboard.press('Tab');
      const samples=await page.evaluate(measure);
      for(const tier of Object.keys(saved)){
        const entries=samples.filter(s=>s.tier===tier).map(s=>[s.style,s.thumbnail]);
        assert.deepEqual(Object.fromEntries(entries),styles);
      }
      rows.push(...samples);
    }
    const minimum=Object.fromEntries(['title','name','selected','border','focus'].map(k=>[k,Math.min(...rows.map(r=>r[k]))]));
    console.log(run,rows.length,minimum);
    for(const [key,value] of Object.entries(minimum))assert.ok(value>=(['border','focus'].includes(key)?3:4.5),key+' '+value);
    for(const [tier,style] of Object.entries(saved))await page.selectOption('[data-tier-style-select="'+tier+'"]',style);
    await page.click('#saveTierSettingsButton');
    await page.locator('#tierSettingsFormMessage').filter({hasText:'已儲存'}).waitFor();
    assert.equal(model.calls.filter(c=>c.action==='admin.member-tiers.save').length,1);
    await page.reload();
    await page.click('#memberTierSettingsTab');
    for(const [tier,style] of Object.entries(saved)){
      assert.equal(await page.inputValue('[data-tier-style-select="'+tier+'"]'),style);
      assert.equal(await page.getAttribute('[data-tier-style-preview="'+tier+'"]','data-style'),style);
    }
    // Restrict the synthetic merchant using the same bootstrap as a lower tier.
    model.entitlements={membershipTierEnabled:true,membershipTiers:['general']};
    await page.reload();
    await page.click('#memberTierSettingsTab');
    for(const width of [320,390,768,1280]){
      await page.setViewportSize({width,height:900});
      const contrasts=await page.evaluate(measure,true);
      assert.equal(contrasts.length,3);
      assert.ok(Math.min(...contrasts)>=4.5,'disabled text '+Math.min(...contrasts));
      for(const [tier,style] of Object.entries(saved)){
        const control=page.locator('[data-tier-style-select="'+tier+'"]');
        assert.equal(await control.isDisabled(),tier!=='general');
        assert.equal(await control.inputValue(),style);
        assert.equal(await page.getAttribute('[data-tier-style-preview="'+tier+'"]','data-style'),style);
        if(tier!=='general'){
          const state=await control.evaluate(el=>{
            el.focus();
            const css=getComputedStyle(el);
            return {focused:el===document.activeElement,opacity:css.opacity,style:css.borderStyle};
          });
          assert.deepEqual(state,{focused:false,opacity:'1',style:'dashed'});
        }
      }
    }
    assert.equal(model.calls.filter(c=>c.action==='admin.member-tiers.save').length,1);
    assert.deepEqual(model.unexpected,[]);
    assert.deepEqual(errors,[]);
  } finally {await page.close();}
}

(async()=>{
  const browser=await chromium.launch(),host=await startFixture();
  try {
    for(const role of ['admin','root'])for(const theme of ['dark','light'])await check(browser,host,role,theme);
  } finally { await browser.close(); await host.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
