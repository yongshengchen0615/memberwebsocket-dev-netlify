const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const database=require('./database.cjs');
const fixture=require('../business-runtime-fixture.cjs');
const migrations=path.resolve(__dirname,'../../../supabase/migrations');
const release=(db,file)=>db.exec(fs.readFileSync(path.join(migrations,file),'utf8'));
const identifier=s=>'"'+s.replaceAll('"','""')+'"';
const migration='20261226031000_booking_activity_exclusive_settings.sql';
test('AC505-050 PG17 merchant-exclusive selection is persisted and scoped across existing and new merchants',async t=>{
 const h=await fixture({...await database()});
 try{
  const a=await h.approve('U'+'2'.repeat(32),'activity-exclusive-a');
  const b=await h.approve('U'+'3'.repeat(32),'activity-exclusive-b');
  const A=identifier(a.runtime_schema),B=identifier(b.runtime_schema);
  const one=async(sql,args=[]) => (await h.db.query(sql,args)).rows[0];
  const seed=async(s,name,active=true)=>(await one(`insert into ${s}.booking_technicians(name,is_active,created_by) values($1,$2,'test:admin') returning id`,[name,active])).id;
  const a1=await seed(A,'QA A-one'),a2=await seed(A,'QA A-two'),a3=await seed(A,'QA A-disabled',false);
  const b1=await seed(B,'QA B-one');
  await h.db.exec('select 1');
  await release(h.db,'20261205164550_booking_primary_selection_policy.sql');
  await h.db.query(`update ${A}.booking_settings set primary_technician_id=$1 where id=1`,[a1]);
  await h.db.query(`update ${B}.booking_settings set primary_technician_id=$1 where id=1`,[b1]);
  if(fs.existsSync(path.join(migrations,migration)))await release(h.db,migration);
  const read=s=>one(`select primary_technician_id,primary_technician_ids,require_primary_technician from ${s}.booking_settings where id=1`);
  const save=(s,ids)=>h.db.query(`update ${s}.booking_settings set primary_technician_ids=$1::uuid[] where id=1`,['{'+ids.join(',')+'}']);
  await t.test('existing single selection remains authoritative for each merchant',async()=>{
   assert.deepEqual(await read(A),{primary_technician_id:a1,primary_technician_ids:[a1],require_primary_technician:true});
   assert.deepEqual(await read(B),{primary_technician_id:b1,primary_technician_ids:[b1],require_primary_technician:true});
  });
  await t.test('multiple valid choices preserve order, scalar compatibility and independent neighboring shop',async()=>{
   await save(A,[a2,a1]);
   assert.deepEqual(await read(A),{primary_technician_id:a2,primary_technician_ids:[a2,a1],require_primary_technician:true});
   assert.deepEqual(await read(B),{primary_technician_id:b1,primary_technician_ids:[b1],require_primary_technician:true});
  });
  await t.test('duplicate, disabled and foreign shop identifiers never change stored selection',async()=>{
   for(const ids of [[a1,a1],[a3],[b1],[a1,b1]])await assert.rejects(save(A,ids),/BOOKING_ACTIVITY_EXCLUSIVE_INVALID/);
   assert.deepEqual(await read(A),{primary_technician_id:a2,primary_technician_ids:[a2,a1],require_primary_technician:true});
  });
  await t.test('unrelated updates preserve list, old scalar writes remain compatible and clearing explicitly disables requirement',async()=>{
   await h.db.exec(`update ${A}.booking_settings set max_party_size=3 where id=1`);
   assert.deepEqual((await read(A)).primary_technician_ids,[a2,a1]);
   await h.db.query(`update ${A}.booking_settings set primary_technician_id=$1 where id=1`,[a1]);
   assert.deepEqual(await read(A),{primary_technician_id:a1,primary_technician_ids:[a1],require_primary_technician:true});
   await save(A,[]);
   assert.deepEqual(await read(A),{primary_technician_id:null,primary_technician_ids:[],require_primary_technician:false});
  });
  await t.test('future provisioned merchant gets list setting and guarded synchronization',async()=>{
   const c=await h.approve('U'+'4'.repeat(32),'activity-exclusive-c'),C=identifier(c.runtime_schema);
   const c1=await seed(C,'QA C-one');
   await save(C,[c1]);
   assert.deepEqual(await read(C),{primary_technician_id:c1,primary_technician_ids:[c1],require_primary_technician:true});
   await assert.rejects(save(C,[a1]),/BOOKING_ACTIVITY_EXCLUSIVE_INVALID/);
  });
 }finally{await h.db.close();}
});
