import { operatorOfferFeature, operatorOfferPermissionIds, selectOperatorOfferFields } from './operator-offer-rules.mjs';
// Root-reviewed merchant operators receive only the intersection of tenant
// features and their own grant. Never infer rights from notification bindings.
export function operatorFeatureScope(tenantFeatures,operatorGrants){
 if(!tenantFeatures||typeof tenantFeatures!=='object'||Array.isArray(tenantFeatures)
   ||!operatorGrants||typeof operatorGrants!=='object'||Array.isArray(operatorGrants))return null;
 const scoped=Object.create(null);
 for(const [feature,enabled] of Object.entries(tenantFeatures)){
  if(feature==='technician'){
   // Merchant-level revocation follows the operator into the booking workspace,
   // but is not itself a grant of operator or booking access.
   if(enabled===false)scoped[feature]=false;
   continue;
  }
  scoped[feature]=enabled===true&&Object.hasOwn(operatorGrants,feature)
    &&operatorGrants[feature]===true;
 }
 return Object.values(scoped).some(Boolean)?scoped:null;
}

// Null is the existing coarse grant. An explicit empty list gives the
// operator access to approved module views, but no delegated mutations.
const operatorReadActions=new Set([
 'admin.bootstrap','admin.summary','admin.sync.status','admin.session.claim','admin.session.status','admin.session.logout',
 'admin.integration-overview','admin.members.list','admin.members.presence.list','admin.member-records.list',
 'admin.terms.list','admin.pointcards.list','admin.event-tickets.list','admin.event-ticket-links.list',
 'admin.fixed-tickets.list','admin.calendar-items.list','admin.ticket-visibility.get',
 'admin.service-grants.catalog','admin.service-grants.preview',
 'admin.booking.bootstrap','admin.booking.manage.bootstrap','admin.booking.list','admin.booking.summary','admin.booking.calendar.day-copy',
 'admin.booking.group.details','admin.booking.phone.slots','admin.booking.contacts',
 'admin.booking.benefits.list','admin.booking.completed.preview','admin.booking.technician-leave.calendar',
 'admin.booking.receipt.list','admin.booking.receipt.options','admin.booking.receipt.url',
 'admin.booking.legacy-closures.list','admin.booking.price.catalog','admin.booking.resources.bootstrap',
 'admin.booking.risk.get','admin.test-mode.bootstrap','admin.test-control.list','admin.test-control.status',
 'admin.test-control.automation-health','admin.test-control.e2e-profile','admin.test-control.replay-manifest',
 'admin.e2e-artifact.signed-url',
]);
export const platinumActions=new Set(['admin.platinum.get','admin.platinum.save','admin.platinum.confirm']);
export const platinumGrants=['membership.manage','membership.grant','points.grant','booking.complete'];
export const directEventAwardPermission='events.member360-direct-award';
export const directEventAwardActions=new Set(['admin.member-event-tickets.catalog','admin.member-event-tickets.issue']);
export const canDirectlyAwardMemberEventTicket=details=>Array.isArray(details)
 &&details.includes(directEventAwardPermission)&&memberRecordsAllowed(details);
const operatorActionGroups={
 [directEventAwardPermission]:[...directEventAwardActions],
 'membership.manage':[
  'admin.member.update','admin.member.remove','admin.member.force-logout','admin.member-tiers.save',
  'admin.terms.activate','admin.terms.draft.save','admin.grant-message-presets.save',
 ],
 'membership.grant':['admin.service_minutes.add'],
 'points.manage':[
  'admin.pointcards.save','admin.pointcards.archive','admin.pointcards.delete','admin.pointcards.remove',
  'admin.pointcards.reorder','admin.tickets.save','admin.tickets.delete','admin.pointcard.settings.save',
 ],
 'points.grant':['admin.stamps.add'],
 'events.manage':[
  'admin.event-tickets.save','admin.event-tickets.delete','admin.event-ticket.settings.save',
  'admin.event-ticket-link.save','admin.event-ticket-links.save','admin.fixed-tickets.save','admin.fixed-tickets.delete',
 ],
 'events.grant':['admin.fixed-tickets.run'],
 'calendar.manage':['admin.calendar-items.save','admin.calendar-items.batch','admin.calendar-items.delete'],
 'booking.review':['admin.booking.reject-walkin','admin.booking.reject-vacation','admin.booking.notifications.read'],
 'booking.edit':[
  'admin.booking.phone.create','admin.booking.proxy.create','admin.booking.proxy.members','admin.booking.proxy.slots','admin.booking.items.update','admin.booking.participants.items.update',
  'admin.booking.participants.technicians.update','admin.booking.benefits.update',
 ],
 'booking.complete':[
  'admin.booking.status.complete','admin.booking.completed.correct','admin.booking.receipt.register',
  'admin.booking.receipt.dismiss',
 ],
 'booking.settings':[
  'admin.booking.member-technicians.get','admin.booking.member-technicians.save','admin.booking.settings.save','admin.booking.messages.save','admin.booking.pending-message.save',
  'admin.booking.reminder-message.save','admin.booking.type.create','admin.booking.type.update',
  'admin.booking.type.reorder','admin.booking.type.delete','admin.booking.service.save',
  'admin.booking.service.delete','admin.booking.services.batch','admin.booking.price.publish',
  'admin.booking.price.cancel','admin.booking.price.reschedule','admin.booking.legacy-closures.archive',
  'admin.booking.risk.release','admin.booking.risk.revoke','admin.booking.risk.save',
 ],
 'booking.roster':['admin.booking.resources.settings.save','admin.booking.resources.technician.save','admin.booking.resources.technician.reorder'],
 'booking.technician-profile':['admin.booking.resources.technician.profile.update'],
 'booking.technician-services':['admin.booking.resources.technician.services.update'],
 'testing.manage':[
  'admin.test-mode.save','admin.test-mode.delete-accounts','admin.test-control.acquire-e2e-lease',
  'admin.test-control.cleanup-ticket-template','admin.test-control.create','admin.test-control.execute',
  'admin.test-control.heartbeat-e2e-lease','admin.test-control.prepare-e2e-fixtures',
  'admin.test-control.prepare-test-account-consents','admin.test-control.purge-test-data',
  'admin.test-control.record-browser-run','admin.test-control.recycle-e2e-runtime','admin.test-control.release-e2e-lease',
 ],
};
const operatorActions=new Map(Object.entries(operatorActionGroups).flatMap(([permission,actions])=>actions.map(action=>[action,permission])));
// Additional permissions delegate a narrower slice of a long-standing group.
const discreteGrants=new Map([
 ['admin.member-tiers.save','membership.tiers'],
 ['admin.terms.draft.save','membership.terms'],
 ['admin.terms.activate','membership.terms'],
 ['admin.booking.messages.save','booking.messages'],
 ['admin.booking.pending-message.save','booking.messages'],
 ['admin.booking.reminder-message.save','booking.messages'],
 ['admin.booking.risk.save','booking.risk'],
 ['admin.booking.risk.revoke','booking.risk'],
 ['admin.booking.risk.release','booking.risk'],
]);
const membershipActions = {
 status:['admin.member.update','membership.member-status'],
 remove:['admin.member.remove','membership.member-removal'],
 forceLogout:['admin.member.force-logout','membership.member-logout'],
 grantPresets:['admin.grant-message-presets.save','membership.grant-presets'],
};
const delegatedMembershipActions = new Map(Object.values(membershipActions));
export function membershipOperatorCapabilities(details, enabled) {
 return Object.fromEntries(Object.entries(membershipActions).map(([name,[action]]) => [
  name, enabled===true&&(details==null||(Array.isArray(details)&&acceptsOperatorPermission(details,'membership.manage','api',action))),
 ]));
}
const customerBookingEditActions=new Set([
 'admin.booking.status.update','admin.booking.items.update','admin.booking.participants.items.update',
 'admin.booking.participants.technicians.update','admin.booking.benefits.update',
]);
const operatorPermissionIds=new Set([...Object.keys(operatorActionGroups),'frontdesk.manage',...discreteGrants.values(),...delegatedMembershipActions.values(),...operatorOfferPermissionIds(),'booking.customer','booking.technician-review','booking.technician-parameters','membership.records','membership.records-scoped','membership.member-actions-scoped']);

function acceptsOperatorPermission(details,permission,endpoint,action){
 if(details.includes(permission))return true;
 const discrete=discreteGrants.get(action)??(endpoint==='api'?delegatedMembershipActions.get(action):undefined);
 if(discrete&&details.includes(discrete))return true;
 return details.includes('booking.customer')&&(permission==='booking.review'||
  (permission==='booking.edit'&&(endpoint==='booking-cancellation-api'||customerBookingEditActions.has(action))));
}
export function validOperatorActionGrants(details,features){
 if(details===null)return true;
 return Array.isArray(details)&&details.length<=operatorPermissionIds.size
  &&new Set(details).size===details.length
  &&details.every(permission=>operatorPermissionIds.has(permission)&&features?.[permission.split('.')[0]]===true
    &&(permission!==directEventAwardPermission||features?.membership===true));
}

// Owner restrictions are optional, but a configured row always has a
// revision. A malformed configured result must never become a legacy owner.
export function configuredOwnerAdminScope(tenantFeatures,record){
 if(record==null)return null;
 const invalid=()=>Object.assign(Error('目前無法確認商家原申請管理員的權限。'),{
  status:503,code:'BUSINESS_ACCESS_UNAVAILABLE',
 });
 if(!record||typeof record!=='object'||Array.isArray(record)
   ||!Number.isSafeInteger(record.version)||record.version<1)throw invalid();
 const {version,featureGrants,actionGrants}=record;
 if(featureGrants===null){
  if(actionGrants!==null)throw invalid();
  return {version,features:null,actionGrants:null};
 }
 if(!featureGrants||typeof featureGrants!=='object'||Array.isArray(featureGrants)
    ||!Object.keys(featureGrants).length||Object.values(featureGrants).some(v=>v!==true)
    ||!validOperatorActionGrants(actionGrants,featureGrants))throw invalid();
 const features=operatorFeatureScope(tenantFeatures,featureGrants);
 if(!features)throw Object.assign(Error('此管理員沒有此商家已開通的操作權限。'),{
  status:403,code:'BUSINESS_ADMIN_REQUIRED',
 });
 return {version,features,actionGrants};
}

export function operatorActionRequirements(endpoint,action,body={}){
 if(endpoint==='pointcard-extension-api'||endpoint==='event-ticket-extension-api'){
  if(body.operation==='admin.settings.get')return [];
  if(body.operation!=='admin.settings.save')return null;
  return [endpoint==='pointcard-extension-api'?'points.manage':'events.manage'];
 }
 if(endpoint==='booking-cancellation-api'){
  if(body.action==='admin.list')return [];
  return ['admin.approve','admin.reject'].includes(body.action)?['booking.edit']:null;
 }
 if(operatorReadActions.has(action))return [];
 if(action==='admin.booking.status.update'){
  const status=String(body.status??'').trim();
  if(status==='cancelled')return ['booking.edit'];
  return ['confirmed','rejected','no_show'].includes(status)?['booking.review']:null;
 }
 if(action==='admin.ticket-visibility.save')return ['points.manage','events.manage'];
 if(action==='admin.service-grants.add')return ['membership.grant','points.grant'];
 if(platinumActions.has(action)&&endpoint==='api')return platinumGrants;
 if(endpoint==='api'&&(action==='admin.member-join-technicians.get'||action==='admin.member-join-technicians.save'))return ['membership.manage'];
 if(action==='admin.membership-rewards.get')return ['membership.manage'];
 if(action==='admin.membership-rewards.save'){
  const setting=body?.setting;
  return ['membership.manage',...(setting?.points?['points.grant']:[]),
    ...(setting?.serviceMinutes!=null?['membership.grant']:[])];
 }
 if(action==='admin.member-grants.add'){
  const requirements=[];
  if(body.points?.length||body.cardId)requirements.push('points.grant');
  if(Number(body.serviceTime?.minutes||body.serviceMinutes||body.serviceTimeMinutes)>0)requirements.push('membership.grant');
  return requirements.length?requirements:null;
 }
 if(action==='admin.settings.copy'){
  const permission=new Map([
   ['card','points.manage'],['pointcard','points.manage'],['point_card','points.manage'],['ticket','points.manage'],
   ['event','events.manage'],['event_ticket','events.manage'],['fixed','events.manage'],['fixed_ticket','events.manage'],
   ['calendar','calendar.manage'],['calendar_item','calendar.manage'],
  ]).get(body.kind);
  return permission?[permission]:null;
 }
 const permission=operatorActions.get(action);
 return permission?[permission]:null;
}
// Legacy arrays granted membership reads. The explicit marker lets a new
// per-person review withhold usage without silently reducing older grants.
export const memberRecordsAllowed = details => details == null
  || (Array.isArray(details) && (!details.includes('membership.records-scoped') || details.includes('membership.records')));

export function assertOperatorAction(details,endpoint,action,body){
 // Direct awards bypass the tier of that individual ticket. Coarse legacy
 // access and other kinds of ticket issuance must never imply this action.
 if(directEventAwardActions.has(action)){
  if(endpoint!=='api'||!canDirectlyAwardMemberEventTicket(details))
   throw Object.assign(Error('你沒有會員 360 直接發放活動票券的權限。'),{status:403,code:'OPERATOR_ACTION_FORBIDDEN'});
  return;
 }
 const offerFeature=operatorOfferFeature(action);
 if(offerFeature&&endpoint==='api'){
  selectOperatorOfferFields(offerFeature,body?.rules,details);
  return;
 }
 if(details==null)return;
 if((platinumActions.has(action)||action==='admin.member-records.list'||action==='admin.booking.member-technicians.get'||action==='admin.booking.member-technicians.save'||action.startsWith('admin.booking.proxy.'))&&!memberRecordsAllowed(details))
  throw Object.assign(Error('你沒有查看會員使用紀錄的權限，請聯絡總管理員。'),{status:403,code:'OPERATOR_ACTION_FORBIDDEN'});
 const requirements=operatorActionRequirements(endpoint,action,body);
 if(!Array.isArray(details)||requirements===null||!requirements.every(permission=>acceptsOperatorPermission(details,permission,endpoint,action))){
  throw Object.assign(Error('你沒有執行此操作的權限，請聯絡總管理員。'),{status:403,code:'OPERATOR_ACTION_FORBIDDEN'});
 }
}
