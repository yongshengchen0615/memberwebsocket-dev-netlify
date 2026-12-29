const fs=require('node:fs'),path=require('node:path');
const sql=name=>fs.readFileSync(path.join(__dirname,'../../../supabase/migrations',name+'.sql'),'utf8');
const first='platform_private.membership_reward_first_events';
const hook='platform_private.apply_membership_reward_first_event';
const gate='platform_private.membership_reward_fulfillment_enabled';
const key=(a,b)=>b?'referral:'+[a.id,b.id].sort().join(':'):'membership_join:'+a.id;
const line=n=>'U'+n.toString(16).padStart(32,'0');

// Use a dedicated disposable business-runtime fixture. Provision the initial
// shop between these steps, then additional shops with a distinct number.
async function prepareStores({db}){
  await db.exec("alter table platform_private.tenants add column if not exists entitlements jsonb not null default '{}'::jsonb");
  await db.exec(sql('20261205162100_event_ticket_type_issuance').split('CREATE FUNCTION platform_private.guard_activity_ticket_definition()')[0]);
}

async function installStoreRpcs({db}){
  await db.exec(sql('20261205164554_member_friend_accept_rewards'));
  await db.exec(sql('20261211055200_friend_coupon_line_notice'));
  await db.exec(sql('20261229150300_membership_reward_settings'));
}

async function store(h,number){
 const {db}=h;
 const {id,runtime_schema:s}=await h.approve(line(500+number),'first-evidence-'+number);
 const one=async(q,p)=>(await db.query(q,p)).rows[0];
 const terms=(await one(`insert into ${s}.membership_terms(version,title,body,status,required,effective_at,activated_at,created_by,updated_by)
  values('fixture-v1','Test','Synthetic only','active',true,now()-interval '1 day',now(),'system','system') returning id`)).id;
 const pending=async(n,memberId=crypto.randomUUID(),isTest=false)=>one(`insert into ${s}.members
  (id,line_user_id,member_code,invite_code,status,membership_status,is_test_account)
  values($1,$2,$3,$4,'active','pending',$5) returning *`,
  [memberId,line(n),'TEST'+n,n.toString(16).toUpperCase().padStart(10,'0'),isTest]);
 const call=(q,p)=>db.transaction(async tx=>{
  await tx.exec('set local role service_role');
  return (await tx.query('select '+s+'.'+q+' result',p)).rows[0].result;
 });
 const join=(m,legacy=false,termsId=terms,termsVersion='fixture-v1')=>{
  const body={lineUserId:m.line_user_id,termsId,termsVersion,accepted:true,
   birthday:'1990-01-01',phone:'+886912345678',surname:'林',salutation:'mr'};
  return legacy?call('accept_membership_terms($1,$2,$3,$4,$5,$6,$7,$8)',Object.values(body)):
   call('accept_membership_terms_api($1)',[body]);
 };
 const action=(a,verb,b)=>call('member_friend_action($1,$2,$3)',[a.line_user_id,verb,b.member_code]);
 const accept=(a,b)=>call('member_friend_accept($1,$2)',[a.line_user_id,b.member_code]);
 const proof=(a,b)=>one(`select * from ${first} where tenant_id=$1 and event_key=$2`,[id,key(a,b)]);
 const settings=async(enabled=true)=>db.query(`insert into platform_private.membership_reward_settings
    (tenant_id,source,enabled,service_minutes,version)
    values($1,'membership_join',$2,10,1),($1,'referral',$2,20,1)
    on conflict(tenant_id,source) do update set enabled=excluded.enabled,
     version=platform_private.membership_reward_settings.version+1`,[id,enabled]);
 return {s,id,one,pending,join,action,accept,proof,settings,terms};
}

module.exports={store,line,key,sql,first,hook,gate,prepareStores,installStoreRpcs};
