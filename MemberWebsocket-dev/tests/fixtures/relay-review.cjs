// Shared synthetic Android frames and TEST-only Edge harness. No external I/O.
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {crc32,deflateSync}=require('node:zlib');
const {Buffer}=require('node:buffer');
const LINE='jp.naver.line.android',chat='合成房間';
const ref='ab120000-45d8-4eaa-a12b-982abbaacbfd', deviceId='ae120000-45d8-4eaa-a12b-982abbaacbfd';
const code=ref.replaceAll('-','').slice(0,10);
const message=id=>'預約識別碼：'+id+'\n\n預約日期：2027-01-02\n預約時間：09:00\n合成服務';
const digest=data=>createHash('sha256').update(data).digest('hex');
const node=(resourceId,text,[left,top,right,bottom],children=[])=>({resourceId,text,packageName:LINE,
  boundsInScreen:{left,top,right,bottom},children,isEnabled:true,isVisibleToUser:true,isClickable:true});
function state(rows,room=chat){
 return {phone_state:{packageName:LINE,keyboardVisible:false,isEditable:false},device_context:{screen_bounds:{width:720,height:1200}},
  a11y_tree:{children:[node('header_title',room,[50,20,630,100]),...rows]}};
}
const quote=(text,reply='確認預約')=>node('chat_ui_row_text_message','',[22,200,430,550],[
 node('chat_ui_replied_original','',[40,220,388,430],[node('chat_ui_content_text',text,[55,232,362,406])]),
 node('chat_ui_message_text',reply,[40,442,388,510])]);
const original=text=>node('chat_ui_row_text_message','',[330,660,705,1050],[node('chat_ui_message_text',text,[350,680,695,1040])]);

// Synthetic geometry only. No claim that LINE always exposes per-line
// accessibility bounds. The ordinary original() has no such evidence.
function separatedOriginal(text,height=62){
 const row=original(text),body=row.children[0];
 const [heading,...rest]=text.split('\n\n');
 body.children=[node('',heading,[350,680,695,680+height]),node('',rest.join('\n\n'),[350,690+height,695,1040])];
 return row;
}

// Valid local PNGs larger than the inline tool limit. No screenshots of people or conversations.
function png(seed,paint){
 const uint=v=>{const buf=Buffer.alloc(4);buf.writeUInt32BE(v);return buf};
 const chunk=(name,data)=>{const raw=Buffer.concat([Buffer.from(name),data]);return Buffer.concat([uint(data.length),raw,uint(crc32(raw))])};
 const width=720,height=1200,stride=width*3+1,raw=Buffer.alloc(height*stride);
 for(let i=0;i<raw.length;i++)if(i%stride)raw[i]=(seed+i)%256;
 paint?.(raw,stride);
 return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',Buffer.concat([uint(width),uint(height),Buffer.from([8,2,0,0,0])])),
  chunk('IDAT',deflateSync(raw,{level:0})),chunk('IEND',Buffer.alloc(0))]);
}
const pictures=[png(1),png(2)];
// The actual TEST entry, HTTP adapter and PNG redaction run here. The database
// and device are isolated doubles. The matching DB contract runs under PG17.
const privateScript=require('node:module').stripTypeScriptTypes(require('node:fs').readFileSync(
 require('node:path').resolve(__dirname,'../../supabase/functions/mobilerun-booking-relay/index.ts'),'utf8').replace(/^import .*$/gm,''));
const band=(x,y,w,h)=>png(5,(raw,stride)=>{
 for(let i=0;i<h;i++){
  const offset=(y+i)*stride+1+x*3;
  raw.fill(240,offset,offset+w*3);
  if(i>=4&&i<Math.min(34,h-4))raw.fill(32,offset+12,offset+(w-4)*3);
 }
});
const samplePair=[band(40,442,348,68),band(350,680,345,72)];
async function reviewService(o={}){
 const {mobilerunPhone}=await import('../../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const permit={tenantId:crypto.randomUUID(),operationId:crypto.randomUUID(),jobId:crypto.randomUUID(),expiresAt:Date.now()+90000,...o.permit};
 const env={SUPABASE_URL:'https://bmwhojszsnxliekkhrka.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'mock',
  MOBILERUN_RELAY_ENABLED:'true',MOBILERUN_RELAY_WORKER_SECRET:'test',MOBILERUN_API_KEY:'test',
  MOBILERUN_PRIVATE_REVIEW_ENABLED:'true',MOBILERUN_PRIVATE_REVIEW_PERMIT:JSON.stringify(permit),...o.env};
 const lease=crypto.randomUUID(),body=message(o.code??code),{tenantId,jobId,operationId}=permit;
 const scope={tenantId,jobId,bookingId:crypto.randomUUID(),bookingVersion:'2026-12-20T00:00:00.000001+00:00',
  chat,replyReference:ref,displayCode:o.code??code,messageSha256:digest(body),bookingDate:'2027-01-02',
  startTime:'09:00',destinationId:crypto.randomUUID(),routeEpoch:crypto.randomUUID(),providerTaskId:'test-task',...o.scope};
 const calls=[],device=[],errors=[],claims=[];
 let handle,tapped=false,stored=null,frame=0;
 const execute=(name,args)=>{
  const {p_tenant,p_operation,p_job,p_action,p_lease,p_pair}=args;
  calls.push(p_action);
  if(name==='mobilerun_relay_worker'&&p_action==='release'&&p_lease===lease&&p_tenant===tenantId)return true;
  if(name!=='mobilerun_private_reply_evidence'||p_tenant!==tenantId||p_job!==jobId||
    (p_action!=='inspect'&&p_operation!==operationId)||(p_action!=='begin'&&p_lease!==lease)){
    errors.push('unexpected RPC or scope');return null;
  }
  if(p_action==='begin')return o.replay?null:lease;
  if(p_action==='inspect')return frame&&o.revoked?null:frame&&o.drift?{...scope,bookingVersion:'2026-12-20T00:00:00.000002+00:00'}:scope;
  assert.deepEqual(p_pair.scope,scope);
  assert.match(p_pair.observationSha256,/^[0-9a-f]{64}$/);
  if(p_action==='claim'){
   claims.push(p_pair.observationSha256);
   return o.duplicate===true||o.duplicate===claims.length?'duplicate':!o.denied;
  }
  if(p_action==='store'){
   if(o.storeDenied)return false;
   stored=p_pair;return true;
  }
  errors.push('unexpected action');return null;
 };
 require('node:vm').runInNewContext(privateScript,{
  Deno:{env:{get:k=>env[k]},serve:fn=>{handle=fn}},Response,crypto,TextEncoder,AbortSignal,
  createClient:()=>({rpc(name,args){
   const result=Promise.resolve(o.rpc?o.rpc(name,args):execute(name,args)).then(data=>({data}));
   result.abortSignal=()=>result;return result;
  }}),
  mobilerunPhone:options=>mobilerunPhone({...options,fetchImpl:async(url,init)=>{
   const path=url.split('/devices/'+options.deviceId)[1];
   device.push(path);
   assert.equal(init.redirect,'error');
   if(path==='')return Response.json({id:options.deviceId,platform:'android',state:'ready',activeTaskId:o.busy?'active':null});
   if(path==='/ui-state'){
    const incoming=o.before??state([quote(body,o.reply)]);
    return Response.json(tapped?(frame===2&&o.afterFrame?o.afterFrame:o.after??state([separatedOriginal(body)])):frame&&o.changed?state([]):incoming);
   }
   if(path==='/tap'){
    if(tapped)errors.push('double tap');
    tapped=true;return new Response(null,{status:o.tapStatus??204});
   }
   if(path==='/screenshots'){
    const bytes=o.unsafe?pictures[frame]:(o.frames??samplePair)[o.same?0:frame];
    frame++;
    return new Response(bytes,{headers:{'Content-Type':'image/png'}});
   }
   errors.push('unexpected device action');throw Error('unexpected');
  }})
 });
 const headers={'x-relay-worker':'test','x-relay-private-review':operationId,...o.headers};
 if(o.tick)delete headers['x-relay-private-review'];
 if(o.noWorker)delete headers['x-relay-worker'];
 const response=await handle(new Request('https://test.invalid/relay',{method:'POST',headers,
   body:JSON.stringify({tenantId:'cannot override',destination:'cannot override'})}));
 assert.equal(await response.text(),'');
 assert.deepEqual(errors,[]);
 return {status:response.status,calls,device,stored,claims,tapped,frame};
}


module.exports={chat,ref,code,deviceId,digest,message,node,state,quote,original,separatedOriginal,pictures,png,reviewService,band};
