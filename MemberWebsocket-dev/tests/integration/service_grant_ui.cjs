const {test}=require('node:test'),assert=require('node:assert/strict'),{JSDOM}=require('jsdom');
const fs=require('node:fs'),path=require('node:path'),read=file=>fs.readFileSync(path.resolve(__dirname,'../../',file),'utf8');

test('service grant category order, same-type decision and one-in-flight latest preview are scoped to the selected merchant and member',async()=>{
 const dom=new JSDOM(read('admin/index.html'),{runScripts:'outside-only',url:'https://fixture.test/admin/?business=shop-a'}),w=dom.window;
 try{
  const source=read('admin/app.js'),start=source.indexOf('  const serviceGrant ='),end=source.indexOf('  async function saveGrant(',start);
  assert.ok(start>=0&&end>start);
  const requests=[],pending=[],dialogs=[];let accept=false,serial=0;
  const catalog={serviceTypes:['腳底','身體'],services:[
   {serviceId:'body',title:'身體60',serviceType:'身體',durationMinutes:60,priceAmount:1100,countsTowardMembership:true},
   {serviceId:'foot-high',title:'腳底60',serviceType:'腳底',durationMinutes:60,priceAmount:1200,countsTowardMembership:true},
   {serviceId:'foot-low',title:'腳底40',serviceType:'腳底',durationMinutes:40,priceAmount:800,countsTowardMembership:true},
   {serviceId:'legacy',title:'未分類服務',serviceType:null,durationMinutes:20,priceAmount:450,countsTowardMembership:true}
  ]};
  w.BusinessContext={slug:'shop-a',generation:1};w.confirm=message=>{dialogs.push(message);return accept;};
  w.MemberSystem={request:async(config,_client,token,action,body)=>{
   requests.push({config,token,action,body:JSON.parse(JSON.stringify(body))});
   if(action.endsWith('.catalog'))return catalog;
   return new Promise((resolve,reject)=>pending.push({resolve,reject,action,body}));
  }};
  w.testCreateId=()=>String(++serial);w.testState={config:{business:'shop-a'},idToken:'verified-shop-a',grantSaving:false,writeConfirmationRequired:false,members:[]};
  w.eval(read('booking/service-price-sort.js'));
  const pointRows=w.document.createElement('div');pointRows.id='grantPointRows';w.document.getElementById('grantStampsFields').append(pointRows);
  w.eval(`
   const state=window.testState;
   const els=Object.fromEntries([...document.querySelectorAll('[id]')].map(el=>[el.id,el]));
   const canUseGrantOption=()=>true,grantPermissionSignature=()=> 'true,true,true';
   let openedGrantPermissions=grantPermissionSignature();
   function createRequestId(){return window.testCreateId();}
   function syncGrantPermissionFields(){}
   function updateGrantOptions(){}
   function hideMessage(el){el.textContent='';el.classList.add('hidden');}
   function showMessage(el,text){el.textContent=text;el.classList.remove('hidden');}
   function handleActionError(error,el){showMessage(el,error.message);}
   function nativeGrantScope(){return ()=>false;}
   function grantMessagePresetPayload(){return {messagePresetId:''};}
   function setSaving(el,busy){el.disabled=busy;}
   function closeGrantModal(){els.grantModal.classList.add('hidden');}
   function showGrantSuccess(){}
   async function refreshAfterSuccessfulWrite(){}
   ${source.slice(start,end)}
   window.changeGrantMode=changeGrantMode; window.saveServiceItemGrant=saveServiceItemGrant;
   document.getElementById('grantServiceList').addEventListener('change',invalidateServicePreview);
   document.getElementById('grantServiceList').addEventListener('input',event=>{if(event.target.matches('input[type=number]'))invalidateServicePreview(event);});
  `);
  const doc=w.document,modal=doc.getElementById('grantModal'),member=doc.getElementById('grantMemberId'),mode=doc.getElementById('grantMode'),save=doc.getElementById('saveGrantButton'),preview=doc.getElementById('grantServicePreview');
  modal.classList.remove('hidden');member.value='U-member-a';mode.value='services';
  await w.changeGrantMode();
  assert.deepEqual([...doc.querySelectorAll('#grantServiceList [data-grant-service-category]')].map(el=>el.dataset.grantServiceCategory),['腳底','身體','未分類']);
  assert.deepEqual([...doc.querySelectorAll('#grantServiceList [data-service-grant-id]')].map(el=>el.dataset.serviceGrantId),['foot-low','foot-high','body','legacy']);
  assert.equal(doc.getElementById('previewServiceGrantButton'),null);
  assert.equal(save.disabled,true);assert.equal(requests.filter(r=>r.action.endsWith('.preview')).length,0);
  const choice=id=>doc.querySelector('[data-service-grant-id="'+id+'"]');
  const qty=id=>choice(id).closest('.grant-service-row').querySelector('input[type=number]');
  const flush=()=>new Promise(resolve=>setImmediate(resolve));
  const settle=(request,data)=>request.resolve({preview:data});
  const resultFor=items=>({items:items.map(item=>({...catalog.services.find(service=>service.serviceId===item.serviceId),quantity:item.quantity})),serviceMinutes:items.reduce((sum,item)=>sum+catalog.services.find(service=>service.serviceId===item.serviceId).durationMinutes*item.quantity,0),points:[],rules:[]});
  choice('foot-low').click();await flush();
  assert.equal(pending.length,1);assert.equal(save.disabled,true);
  choice('foot-high').click();await flush();assert.match(dialogs.at(-1),/相同類型「腳底」.*腳底40/);assert.equal(choice('foot-high').checked,false);assert.equal(pending.length,1);
  accept=true;choice('foot-high').click();choice('foot-low').click();
  qty('foot-high').value='2';qty('foot-high').dispatchEvent(new w.Event('input',{bubbles:true}));qty('foot-high').dispatchEvent(new w.Event('change',{bubbles:true}));
  assert.equal(pending.length,1,'only one preview in flight while edits supersede it');
  settle(pending[0],resultFor(pending[0].body.items));await flush();
  assert.equal(pending.length,2);assert.deepEqual(JSON.parse(JSON.stringify(pending[1].body.items)),[{serviceId:'foot-high',quantity:2}]);
  assert.equal(save.disabled,true);assert.doesNotMatch(preview.textContent,/腳底40/);
  settle(pending[1],resultFor(pending[1].body.items));await flush();
  assert.equal(save.disabled,false);assert.match(preview.textContent,/120 分鐘/);
  qty('foot-high').value='';qty('foot-high').dispatchEvent(new w.Event('input',{bubbles:true}));
  assert.equal(save.disabled,true);assert.equal(pending.length,2);assert.doesNotMatch(preview.textContent,/120 分鐘/);
  qty('foot-high').value='1';qty('foot-high').dispatchEvent(new w.Event('input',{bubbles:true}));
  await flush();assert.equal(pending.length,3);
  member.value='U-member-b';w.BusinessContext.generation++;w.testState.config={business:'shop-b'};w.BusinessContext.slug='shop-b';
  settle(pending[2],resultFor(pending[2].body.items));await flush();
  assert.equal(save.disabled,true);assert.doesNotMatch(preview.textContent,/60 分鐘/);assert.equal(doc.querySelectorAll('#grantServiceList [data-service-grant-id]').length,0);
  await w.saveServiceItemGrant();assert.equal(requests.filter(r=>r.action.endsWith('.add')).length,0);
  // Re-enter same shared dialog with a fresh catalog after changing scope.
  await w.changeGrantMode();choice('legacy').click();await flush();
  qty('legacy').value='2';qty('legacy').dispatchEvent(new w.Event('input',{bubbles:true}));
  qty('legacy').value='1';qty('legacy').dispatchEvent(new w.Event('input',{bubbles:true}));
  assert.equal(pending.length,4);
  settle(pending[3],resultFor(pending[3].body.items));await flush();assert.equal(save.disabled,false);
  assert.equal(pending.length,4,'returning to the exact in-flight selection reuses its authoritative preview');
  qty('legacy').value='2';qty('legacy').dispatchEvent(new w.Event('input',{bubbles:true}));await flush();
  pending[4].reject(Error('暫時無法讀取'));await flush();assert.equal(save.disabled,true);assert.doesNotMatch(preview.textContent,/40 分鐘/);
  qty('legacy').value='1';qty('legacy').dispatchEvent(new w.Event('input',{bubbles:true}));await flush();
  settle(pending[5],resultFor(pending[5].body.items));await flush();assert.equal(save.disabled,false);

  const first=w.saveServiceItemGrant(),second=w.saveServiceItemGrant();await flush();
  assert.equal(requests.filter(r=>r.action.endsWith('.add')).length,1);
  const add=pending.find(request=>request.action.endsWith('.add'));assert.equal(add.body.lineUserId,'U-member-b');
  assert.deepEqual(JSON.parse(JSON.stringify(add.body.items)),[{serviceId:'legacy',quantity:1}]);
  add.resolve({grant:{preview:resultFor(add.body.items)}});await Promise.all([first,second]);
  assert.equal(modal.classList.contains('hidden'),true);
 }finally{w.close();}
});
