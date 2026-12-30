import { usableDatesEnabled, offerDateWritesEnabled, validOfferDates, adminOfferDates } from './offer-usable-dates.mjs';
import { AUTO_ACCENT, resolveOfferAccent, offerAccentMode, offerTierStyleKey } from './offer-accent.mjs';
import { PlatformError } from './platform-policy.mjs';
const tierLabels = {general:'銅級會員',silver:'銀級會員',gold:'金級會員',platinum:'白金會員'};
const fields=(input,keys)=>Object.fromEntries(keys.map(key=>[key,input[key]]));
const list=x=>Array.isArray(x)?x:[];
const hasGroups=x=>list(x?.required_service_groups).length!==0;
const eventDefinition=['title','ticketType','description','usageMethod','usageInstructions','prizes','status','requiresLocation','redemptionLocations'];
const calendarDefinition=['title','description','status','startsOn','endsOn','linkLabel','linkUrl'];

export const nativeOfferReads=new Set(['admin.event-tickets.list','admin.calendar-items.list']);
export const nativeOfferWrites=new Set(['admin.event-tickets.save','admin.event-tickets.delete','admin.calendar-items.save','admin.calendar-items.delete']);
const eventTicket=action=>action==='admin.event-tickets.list'||action==='admin.event-tickets.save'||action==='admin.event-tickets.delete';
export function nativeOfferInput(body,{record,nativeId,nativeDate,uuid}) {
  const action=body.action;
  const event=eventTicket(action);
  if(nativeOfferReads.has(action))return {};
  const input=event?body.eventTicket:body.calendarItem;
  const idKey=event?'eventTicketId':'calendarItemId';
  const invalid=()=>new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認票券或會員活動設定與資料版本。');
  const saving=action.endsWith('.save');
  if(saving&&!record(input))throw invalid();
  const id=(saving?input[idKey]:body[idKey])||null;
  const expectedUpdatedAt=body.expectedUpdatedAt||null;
  if(id!==null&&(!nativeId(id)||!nativeDate(expectedUpdatedAt))||
     id===null&&(!saving||expectedUpdatedAt!==null))throw invalid();
  const draftOnly=Object.hasOwn(body,'draftOnly')?body.draftOnly:undefined;
  if(draftOnly!==undefined&&typeof draftOnly!=='boolean')throw invalid();
  const mode=draftOnly===undefined?{}:{draftOnly};
  if(!saving)return {id,expectedUpdatedAt,...mode};
  if(!uuid.test(body.requestId||'')||!event&&input.itemType!=='event')throw invalid();
  if(event&&input.allowTransfer!==undefined&&typeof input.allowTransfer!=='boolean')throw invalid();
  const groupMode=input.requiredServiceMatchMode==='groups';
  const rules={
    ...fields(input,['allowedTierKeys','visibilityPolicy','minBookingAmountMode','minBookingAmount',
      'minBookingServiceIds','minBookingPartySize','maxBookingPartySize']),
    requiredServiceIds:groupMode?[]:input.requiredServiceIds,
    requiredServiceMatchMode:input.requiredServiceMatchMode==='all'?'all':'any',
    requiredServiceGroups:groupMode?input.requiredServiceGroups:[],
  };
  if(!Array.isArray(rules.requiredServiceGroups)||groupMode&&rules.requiredServiceGroups.length===0)throw invalid();
  const offer=event
    ? {...fields(input,['startsOn','endsOn','validityMode','validityDays','quota']),
      definition:{...fields(input,eventDefinition),...(input.allowTransfer===undefined?{}:{allowTransfer:input.allowTransfer})},rules}
    : {...fields(input,calendarDefinition),rules};
  if(Object.hasOwn(input,'usableDates')){
    if(!offerDateWritesEnabled||draftOnly||body.calendarDraftOnly)
      throw new PlatformError(403,'PLATFORM_FEATURE_DISABLED','尚未開放指定可使用日期。');
    if(!validOfferDates(input,event))throw invalid();
    offer.usableDates=input.usableDates;
  }
  return {id,expectedUpdatedAt,requestId:body.requestId,offer,...mode};
}

export function nativeOfferOutput(action,data) {
  if(action.endsWith('.delete'))return data;
  if(!Array.isArray(data?.offers)||!Array.isArray(data?.bookingServices))
    throw new PlatformError(503,'PLATFORM_DATABASE_UNAVAILABLE','無法確認票券或會員活動設定。');
  const event=eventTicket(action);
  const tiers=list(data.tiers);
  const tiersEnabled=data.tiersEnabled!==false;
  const mapped=data.offers.map(row=>{
    const keys=Array.isArray(row.allowed_tier_keys)?row.allowed_tier_keys:Object.keys(tierLabels);
    const tierAccent=event||row.item_type==='event';
    const common={
      ...(!offerDateWritesEnabled||data.pendingActivation===true?{}:adminOfferDates(row,event)),
      title:row.title, description:row.description||'',status:row.status,startsOn:row.starts_on||'',endsOn:row.ends_on||'',
      accent:resolveOfferAccent(tierAccent?AUTO_ACCENT:row.accent,
        tiersEnabled?keys:['platinum'],tiers),
      accentMode:tierAccent?'lowest_tier':offerAccentMode(row.accent),
      tierStyleKey:tierAccent?(tiersEnabled?offerTierStyleKey(keys,tiers):'platinum'):null,
      allowedTierKeys:event||tiersEnabled?keys:[],visibilityPolicy:row.visibility_policy||'eligible_only',
      requiredServiceIds:list(row.required_service_ids),requiredServiceGroups:list(row.required_service_groups),
      requiredServiceMatchMode:hasGroups(row)?'groups':row.required_service_match_mode==='all'?'all':'any',
      minBookingAmountMode:row.min_booking_amount_mode||'none',minBookingAmount:Number(row.min_booking_amount||0),
      minBookingServiceIds:list(row.min_booking_service_ids),minBookingPartySize:Number(row.min_booking_party_size||0),
      maxBookingPartySize:Number(row.max_booking_party_size||0),createdAt:row.created_at,updatedAt:row.updated_at,
    };
    if(!event)return {...common,calendarItemId:row.calendar_item_id,itemType:row.item_type,
      linkLabel:row.link_label||'',linkUrl:row.link_url||'',...(data.pendingActivation===true?{pendingActivation:true,
       existingDefinition:row.existing_definition===true,hasPendingDefinition:row.has_pending_definition===true}:{})};
    const locations=row.requires_location?list(row.redemption_locations):[];
    return {...common,...(data.pendingActivation===true?{pendingActivation:true,pendingCalendarEnabled:row.calendar_enabled===true,
      existingDefinition:row.existing_definition===true,hasPendingDefinition:row.has_pending_definition===true}:{}),
      ...(typeof row.calendar_enabled==='boolean'?{pendingCalendarEnabled:row.calendar_enabled}:{}),eventTicketId:row.event_ticket_id,ticketType:row.ticket_type,usageMethod:row.usage_method||'',
      usageInstructions:row.usage_instructions||'',prizes:list(row.prizes),validityMode:row.validity_mode||'fixed',
      validityDays:row.validity_days??null,quota:Number(row.quota||0),claimedCount:Number(row.claimed_count||0),
      usedCount:Number(row.used_count||0),allowTransfer:row.allow_transfer!==false,requiresLocation:Boolean(row.requires_location),
      redemptionLocationNames:locations.map(location=>String(location.name||'')).filter(Boolean),redemptionLocations:locations,
      redemptionLatitude:locations[0]?.latitude??null,redemptionLongitude:locations[0]?.longitude??null,
      redemptionRadiusMeters:locations[0]?.radiusMeters??null,requiredServiceTypes:[],
      allowedTierLabels:tiersEnabled?keys.map(key=>tierLabels[key]).filter(Boolean):[]};
  });
  const draft=data.pendingActivation===true?{pendingActivation:true}:{};
  if(action.endsWith('.save'))return event?{eventTicket:mapped[0]||null,...draft}:{calendarItem:mapped[0]||null,...draft};
  const capability=offerDateWritesEnabled&&data.pendingActivation!==true?{usableDatesEnabled}:{};
  if(event)return {eventTickets:mapped,bookingServices:data.bookingServices,...draft,...capability,
    stats:data.pendingActivation===true?{}:{activeEventTicketCount:mapped.filter(row=>row.status==='active').length}};
  return {calendarItems:mapped,bookingServices:data.bookingServices,...draft,...capability};
}

export const nativeFixedReads=new Set(['admin.fixed-tickets.list']);
export const nativeFixedWrites=new Set(['admin.fixed-tickets.save','admin.fixed-tickets.delete']);
export function nativeFixedInput(body,{record,nativeId,nativeDate,uuid}) {
  if(nativeFixedReads.has(body.action))return {};
  const invalid=()=>new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認固定票券設定與資料版本。');
  const saving=body.action==='admin.fixed-tickets.save', template=body.template;
  if(saving&&(!record(template)||!uuid.test(body.requestId||'')))throw invalid();
  const id=(saving?template.fixedTicketId:body.fixedTicketId)||null;
  const expectedUpdatedAt=body.expectedUpdatedAt||null;
  if(id!==null&&(!nativeId(id)||!nativeDate(expectedUpdatedAt))||
     id===null&&(!saving||expectedUpdatedAt!==null))throw invalid();
  if(Object.hasOwn(body,'draftOnly')&&typeof body.draftOnly!=='boolean')throw invalid();
  const mode=Object.hasOwn(body,'draftOnly')?{draftOnly:body.draftOnly}:{};
  if(Object.hasOwn(body,'calendarDraftOnly')){
    if(!saving||body.calendarDraftOnly!==true||typeof template.calendarEnabled!=='boolean')throw invalid();
    mode.calendarDraftOnly=true;
  }
  if(!saving)return {id,expectedUpdatedAt,...mode};
  const settings={
    definition:fields(template,eventDefinition.filter(key=>!['ticketType','prizes'].includes(key))),
    ...fields(template,['scheduleType','scheduleMonth','scheduleDay','scheduleWeekday','expiryMode','expiryDate',
      'expiryDays','accent','allowedTierKeys','quota','notifyLine','notifyTime','calendarEnabled']),
  };
  return {id,expectedUpdatedAt,settings,requestId:body.requestId,...mode};
}

export function nativeFixedOutput(data) {
  if(!Array.isArray(data?.templates))throw new PlatformError(503,'PLATFORM_DATABASE_UNAVAILABLE','無法確認固定票券設定。');
  const keys=['scheduleType','scheduleMonth','scheduleDay','scheduleWeekday','expiryMode','expiryDate',
    'expiryDays','quota','accent','allowedTierKeys','notifyLine','notifyTime','calendarEnabled','updatedAt'];
  const templates=data.templates.map(row=>({...fields(row,keys),...fields(row.definition,eventDefinition.filter(key=>!['ticketType','prizes'].includes(key))),
    fixedTicketId:row.id,expiryDate:row.expiryDate||'',...(data.pendingActivation===true?{pendingActivation:true,
     existingDefinition:row.existingDefinition===true,hasPendingDefinition:row.hasPendingDefinition===true}:{})}));
  const pending=data.pendingActivation===true?{pendingActivation:true}:{};
  if(data.savedId)return {templates,template:templates.find(row=>row.fixedTicketId===data.savedId)||null,run:null,...pending};
  return data.deleted?{templates,deleted:true,fixedTicketId:data.fixedTicketId,...pending,...(data.draftOnly===true?{draftOnly:true,restoredExisting:data.restoredExisting===true}:{})}:{templates,...pending};
}
