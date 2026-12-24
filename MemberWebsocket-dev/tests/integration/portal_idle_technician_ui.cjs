const {test}=require('node:test'),assert=require('node:assert/strict'),{JSDOM}=require('jsdom'),fs=require('node:fs'),path=require('node:path');
const base=path.resolve(__dirname,'../..');const flush=async()=>{for(let i=0;i<100;i++)await Promise.resolve();};
test('AC-IDLE-FLP-TECH-UI-001: configured technician expires without background renewal and returning signs in automatically',async()=>{
 const dom=new JSDOM(fs.readFileSync(path.join(base,'technician/index.html'),'utf8'),{url:'https://fixture.test/technician/?business=shop-a',runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window;let hidden=false,clock=Date.now(),id=0,signins=0,logouts=0;const alarms=new Map(),reads=[];
 Object.defineProperty(w.document,'visibilityState',{get:()=>hidden?'hidden':'visible'});Object.defineProperty(w.document,'hidden',{get:()=>hidden});
 w.Date.now=()=>clock;w.setTimeout=(f,delay)=>{alarms.set(++id,{f,at:clock+delay});return id;};w.clearTimeout=k=>alarms.delete(k);w.AbortSignal.timeout=AbortSignal.timeout;
 w.liff={init:async()=>{signins++;},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=> 'synthetic-technician',logout:()=>logouts++,getContext:()=>({type:'utou'})};
 const ok=data=>({ok:true,status:200,json:async()=>({ok:true,data})});
 w.fetch=async(_url,init)=>{if(!init?.body)return{ok:true,json:async()=>({supabaseUrl:'https://fixturetest.supabase.co',supabaseFunctionUrl:'https://fixturetest.supabase.co/functions/v1/api',supabasePublishableKey:'fixture'})};const b=JSON.parse(init.body);reads.push(b);assert.equal(b.business,'shop-a');
  if(b.action==='technician.public')return ok({business:'shop-a',name:'合成商家',enabled:true,liffId:'2010888888-fixture',portalIdleMinutes:1});
  if(b.action==='technician.bootstrap')return ok({application:{status:'approved',linked:true,displayName:'合成技師'},schedule:{workStartTime:'09:00',workEndTime:'18:00'},vacations:[],version:'a'.repeat(64)});
  if(b.action==='technician.booking.month')return ok({month:b.month,dates:[]});throw Error(b.action);};
 try{w.eval(fs.readFileSync(path.join(base,'portal-browser-idle.js'),'utf8'));w.eval(fs.readFileSync(path.join(base,'technician/app.js'),'utf8'));await flush();const d=w.document;
  assert.equal(d.getElementById('workHoursPanel').hidden,false);assert.equal(signins,1);
  assert.equal(reads.find(b=>b.action==='technician.bootstrap').portalIdle?.operation,'begin');assert.equal(reads.find(b=>b.action==='technician.booking.month').portalIdle?.operation,'check');
  hidden=true;d.dispatchEvent(new w.Event('visibilitychange'));clock+=60_000;for(const [k,a] of [...alarms])if(a.at<=clock&&alarms.delete(k))a.f();await flush();
  assert.equal(d.getElementById('workHoursPanel').hidden,true);assert.equal(d.getElementById('technicianName').textContent,'');assert.equal(signins,1);assert.equal(logouts,0,'never logout whole LINE App');
  assert.equal(d.getElementById('refreshPortal').hidden,true,'no required manual relogin');
  hidden=false;d.dispatchEvent(new w.Event('visibilitychange'));await flush();assert.equal(signins,2);assert.equal(d.getElementById('workHoursPanel').hidden,false);
  const boots=reads.filter(b=>b.action==='technician.bootstrap');assert.equal(boots.length,2);assert.notEqual(boots[0].portalIdle.key,boots[1].portalIdle.key);assert.equal(boots[1].portalIdle.operation,'begin');
 }finally{w.close();}
});
