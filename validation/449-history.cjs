// Disposable, owner-only harness. The canonical RPC's transaction also owns the
// observation, the receipt and the outbox. Neither a caller's history flag nor
// a missing historical LINE ID can turn a pre-cutover row into a new event.
const assert=require('node:assert/strict');

function history(db,tenant,schema,terms,testAccount) {
  assert.equal(schema,'business_'+tenant.id.replaceAll('-',''));
  const one=async(tx,sql,args)=>(await tx.query(sql,args)).rows[0];
  const pending=async(letter,id=crypto.randomUUID())=>one(db,`insert into ${schema}.members
    (id,line_user_id,member_code,invite_code,status,membership_status,is_test_account)
    values ($1,$2,$3,$4,'active','pending',$5) returning *`,
    [id,'U'+letter.repeat(32),letter.toUpperCase().repeat(4),letter.toUpperCase()+'000000001',testAccount]);
  const member=(tx,id)=>one(tx,`select * from ${schema}.members where id=$1`,[id]);
  const pair=(tx,a,b)=>one(tx,`select * from ${schema}.member_friendships
    where member_a=least($1::uuid,$2::uuid) and member_b=greatest($1::uuid,$2::uuid)`,[a.id,b.id]);
  const request=(a,op,b)=>one(db,`select ${schema}.member_friend_action($1,$2,$3) result`,
    [a.line_user_id,op,b.member_code]);
  const watch=()=>db.query('select isolated_449.watch($1)',[tenant.id]);
  const enable=(policy)=>db.query(`insert into isolated_449.reward_settings(tenant_id,source,enabled)
    values($1,$2,$3) on conflict(tenant_id,source) do update set enabled=excluded.enabled`,
    [tenant.id,policy.source,policy.enabled]);

  async function activate(tx,m,legacy=false){
    const payload={lineUserId:m.line_user_id,termsId:terms.id,termsVersion:'qa449-v1',accepted:true,
      birthday:'1990-01-01',phone:'+886912345678',surname:'林',salutation:'mr'};
    const result=legacy
      ?await one(tx,`select ${schema}.accept_membership_terms($1,$2,$3,$4,$5,$6,$7,$8) joined`,Object.values(payload))
      :await one(tx,`select ${schema}.accept_membership_terms_api($1::jsonb) joined`,[payload]);
    return result.joined;
  }
  const accept=(tx,a,b)=>one(tx,`select ${schema}.member_friend_accept($1,$2) result`,[a.line_user_id,b.member_code]);

  // The trigger captures the first state transition before the canonical
  // audit insert. Read both inside that transaction after the RPC returns.
  async function proof(tx,source,actor,recipient){
    const join=source==='membership_join';
    const key=join?'membership_join:'+actor.id:'referral:'+ [actor.id,recipient.id].sort().join(':');
    const action=join?'MEMBERSHIP_JOIN_CONSENT':'FRIEND_ACCEPT';
    const row=await one(tx,`update isolated_449.first_events e set phase='closed',audit_id=a.audit_id
      from ${schema}.audit_logs a join ${schema}.members m on m.line_user_id=a.actor_line_user_id
      where e.tenant_id=$1 and e.event_key=$2 and e.phase='observed' and e.transition_xid=pg_current_xact_id()
        and e.actor_id=m.id and e.actor_id=$3 and e.recipient_id=$4
        and a.target_id=e.recipient_id::text and a.actor_role='member' and a.target_type='member'
        and a.result='success' and a.action=$5 and a.created_at=now()
        and m.status='active' and m.membership_status='active'
        and ($5='FRIEND_ACCEPT' or (m.joined_at=a.created_at and a.detail->>'scope'='production'
          and exists(select 1 from ${schema}.membership_consents c join ${schema}.membership_terms t on c.terms_id=t.id
            where c.member_id=m.id and c.terms_id::text=a.detail->>'termsId' and t.version=a.detail->>'version'
             and c.accepted_at=a.created_at and c.result='accepted')
          and not exists(select 1 from ${schema}.audit_logs old where old.target_id=m.id::text
            and old.action='MEMBERSHIP_JOIN_CONSENT' and old.result='success' and old.id<>a.id)))
      returning e.eligible,e.tenant_id,e.event_key,e.recipient_id,e.audit_id,e.previous_status`,
      [tenant.id,key,actor.id,recipient.id,action]);
    return {previousStatus:row?.previous_status,firstProof:row?.eligible?{
      tenantId:row.tenant_id,eventKey:row.event_key,recipientId:row.recipient_id,
      action,auditId:row.audit_id}:null};
  }
  async function transition(tx,actor,requester=null,legacy=false) {
    const source=requester?'referral':'membership_join';
    // Run the real entrypoint with its service privileges. The private
    // journal and synthetic writer remain inaccessible to the service role.
    await tx.query('set local role service_role');
    const changed=requester?!(await accept(tx,actor,requester)).result.alreadyApplied:await activate(tx,actor,legacy);
    await tx.query('reset role');
    const evidence=changed?await proof(tx,source,actor,requester??actor):{firstProof:null};
    return {source,tenant,verifiedTenantId:tenant.id,...evidence,
      member:await member(tx,actor.id),requester:requester?await member(tx,requester.id):null,
      friendship:requester?await pair(tx,actor,requester):null};
  }
  return {pending,member,pair,request,watch,enable,activate,accept,transition};
}
module.exports=history;
