const test = require('node:test');
const assert = require('node:assert/strict');

test('technician profile and service grants are independent of roster and review', async () => {
  const { validOperatorActionGrants, assertOperatorAction } = await import('../supabase/functions/_shared/merchant-operator-policy.mjs');
  const { businessBootstrap } = await import('../supabase/functions/_shared/business-policy.mjs');
  const profile = 'booking.technician-profile';
  const services = 'booking.technician-services';
  const action = suffix => 'admin.booking.resources.technician.' + suffix;
  const endpoint = 'booking-group-api';
  for (const [grant, other, edit, excluded] of [[profile, services, 'profile.update', 'services.update'], [services, profile, 'services.update', 'profile.update']]) {
    assert.equal(validOperatorActionGrants([grant], { booking: true }), true);
    assert.equal(validOperatorActionGrants([grant], { booking: false }), false);
    assert.doesNotThrow(() => assertOperatorAction([grant], endpoint, action(edit), {}));
    assert.throws(() => assertOperatorAction([grant], endpoint, action(excluded), {}), { code: 'OPERATOR_ACTION_FORBIDDEN' });
    assert.throws(() => assertOperatorAction([other], endpoint, action(edit), {}), { code: 'OPERATOR_ACTION_FORBIDDEN' });
    assert.throws(() => assertOperatorAction([grant], endpoint, action('save'), {}), { code: 'OPERATOR_ACTION_FORBIDDEN' });
    const capabilities = features => businessBootstrap({}, { features, operatorActionGrants: [grant] }).operatorCapabilities;
    assert.equal(capabilities({ booking: true }).technicianProfile, grant === profile);
    assert.equal(capabilities({ booking: true }).technicianServices, grant === services);
    assert.equal(capabilities({ booking: true }).technicianRoster, false);
    assert.equal(capabilities({ booking: true }).technicianReview, false);
    assert.equal(capabilities({ booking: true, technician: false }).technicianProfile, false);
    assert.equal(capabilities({ booking: true, technician: false }).technicianServices, false);
  }
  assert.doesNotThrow(() => assertOperatorAction(['booking.roster'], endpoint, action('save'), {}));
});

test('merchant technician workspace fails closed for missing/disabled grants and preserves approved and legacy modes',()=>{
  const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
  const source=fs.readFileSync(path.resolve(__dirname,'../admin/business-workspace.js'),'utf8');
  const guard=source.slice(source.indexOf(' function permitsTechnicianOperations'),source.indexOf(' function revokeTechnicianScope'));
  const window={BusinessContext:{slug:'merchant-a'}};
  const context=vm.createContext({window});
  const probe=vm.runInContext(guard+'; (data)=>[permitsTechnicianOperations(data),canManageTechnicianRoster(data)]',context);
  const open={features:{booking:true,technician:true},business:{slug:'merchant-a'}};
  const check=(data,expected)=>assert.deepEqual(Array.from(probe(data)),expected);
  check({...open,operatorCapabilities:{technicianProfile:true}},[true,false]);
  check({...open,operatorCapabilities:{technicianServices:true}},[true,false]);
  check({...open,operatorCapabilities:{technicianRoster:true}},[true,true]);
  check({...open,features:{booking:true,technician:false},operatorCapabilities:{technicianRoster:true}},[false,false]);
  check({...open,business:{slug:'merchant-b'},operatorCapabilities:{technicianRoster:true}},[false,false]);
  window.NativeAdminWorkbench={};
  check({...open,authorization:'platform-root'},[true,true]);
  check({...open,authorization:'platform-root',operatorCapabilities:{technicianRoster:false}},[true,false]);
  window.BusinessContext.slug='';
  check({features:{booking:true}},[false,true]);
});

test('late technician roster response is discarded after revocation even if access is granted again',async()=>{
  const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
  const source=fs.readFileSync(path.resolve(__dirname,'../admin/booking-resources.js'),'utf8');
  const block=source.slice(source.indexOf('  async function refresh(showFeedback)'),source.indexOf('  function renderPrimaryOptions'));
  const state={technicianAccessRevision:0,serviceCatalogRevision:0};
  let resolveInitial,callCount=0;const original=new Promise(resolve=>{resolveInitial=resolve;});
  const rendered=[];
  const fields=new Map();
  const context=vm.createContext({state,window:{BusinessContext:{generation:1}},
    document:{getElementById:id=>fields.get(id)||fields.set(id,{}).get(id)},
    ids:{maxPartySize:'max',allowMemberOnsiteFemale:'female',allowMemberOnsiteGeneral:'general'},
    bookingGranted:()=>true,technicianOperationsAvailable:()=>true,
    request:()=>++callCount===1?original:Promise.resolve({technicians:[{name:'fresh'}]}),
    renderPrimaryOptions(){},renderTechnicians(){rendered.push(state.data.technicians.map(row=>row.name).join(','));},
    showMessage(){},updateTechnicianServiceCatalog(){}});
  const refresh=vm.runInContext(block+'; refresh',context);
  const finish=refresh(false);
  state.technicianAccessRevision++;
  resolveInitial({technicians:[{name:'stale'}]});
  await finish;
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(rendered,['','fresh']);
});
