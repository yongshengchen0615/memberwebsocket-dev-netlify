import {bookingPriceOptions} from './booking-price-publishing.mjs';

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const id=value=>typeof value==='string'&&uuid.test(value);
const only=(obj,keys)=>obj!==null&&typeof obj==='object'&&!Array.isArray(obj)&&Object.keys(obj).every(k=>keys.includes(k));
const validItems=items=>Array.isArray(items)&&items.length>0&&items.length<=20&&
  items.every(item=>only(item,['serviceId','quantity'])&&id(item.serviceId)&&
    item.serviceId!=='00000000-0000-4000-8000-000000000010'&&[1,2].includes(item.quantity))&&
  new Set(items.map(item=>item.serviceId.toLowerCase())).size===items.length;

export const memberBookingProxyActions=new Set(['admin.booking.proxy.members','admin.booking.proxy.slots','admin.booking.proxy.create']);

// Both callers have independently authenticated an administrator. Never pass
// their envelope or a client-supplied member projection to the booking engine.
export async function adminMemberBooking({body,native,rpc,readSlots,ErrorType}){
  const invalid=()=>new ErrorType(400,'INVALID_PROXY_BOOKING','請重新選擇會員、預約人與服務項目。');
  if(!memberBookingProxyActions.has(body.action))throw invalid();
  // The admin client includes this marker even on reads. It grants no price override.
  if(body.pricePublishing!==undefined&&body.pricePublishing!==true)throw invalid();
  const fields=['action','business','pricePublishing','expectedPrices',...(native?['surface','workbenchSession']:['idToken','clientType'])];
  try{bookingPriceOptions(body);}
  catch{throw new ErrorType(400,'INVALID_BOOKING_PRICE_QUOTE','服務價格資料不正確，請重新整理。');}
  if(body.action==='admin.booking.proxy.members'){
    // Each read reaches the same tenant/actor guard. Never accept a projection
    // from a previous page as proof that a member can still be booked.
    if(body.page===true&&only(body,[...fields,'page','after'])){
      const {after}=body;
      if(after===undefined)return await rpc({operation:'members',page:true});
      if(typeof after!=='string'||!after.trim()||after.length>4096||after.includes('\0'))throw invalid();
      return await rpc({operation:'members',page:true,after});
    }
    if(id(body.memberId)&&only(body,[...fields,'memberId'])){
      return await rpc({operation:'members',memberId:body.memberId});
    }
    // Keep old nonempty search requests usable during a rolling update.
    if(!only(body,[...fields,'query'])||typeof body.query!=='string'||!body.query.trim()||body.query.length>50)throw invalid();
    return await rpc({operation:'members',query:body.query.trim()});
  }

  const create=body.action==='admin.booking.proxy.create';
  const {memberId,participants,bookingDate,startTime,requestId}=body;
  const adminNote=body.adminNote??'';
  if(!only(body,[...fields,'memberId','participants','bookingDate',...(create?['startTime','requestId','adminNote']:[])])||
      !id(memberId)||typeof bookingDate!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(bookingDate)||
      !Array.isArray(participants)||participants.length<1||participants.length>10||
      !participants.every(p=>only(p,['technicianId','gender','items'])&&(p.technicianId===null||id(p.technicianId))&&
        ['male','female'].includes(p.gender)&&validItems(p.items)))throw invalid();
  if(create&&(typeof requestId!=='string'||!requestId.startsWith('PROXY-')||!id(requestId.slice(6))||
      typeof startTime!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(startTime)||
      typeof adminNote!=='string'||adminNote.length>500))throw invalid();
  const proposal={memberId,requestId,bookingDate,startTime,participants,adminNote:adminNote.trim()};
  // A retry must find its own receipt before asking the now-occupied slot
  // for availability. The write RPC also performs this check under lock.
  const auth=await rpc(create?{operation:'inspect',...proposal}:{operation:'profile',memberId});
  if(create&&auth?.replayed===true&&id(auth.bookingId))return auth;
  if(auth?.member?.id!==memberId)throw new ErrorType(409,'PROXY_MEMBER_UNAVAILABLE','目前無法替此會員預約，請重新選擇。');
  const quote=await readSlots(auth.member,{bookingDate,participants});
  const {slots,totalDurationMinutes,storeServiceMinutes,earliestBookingDate,latestBookingDate,holidayBlocked}=quote;
  if(!create)return {slots,totalDurationMinutes,storeServiceMinutes,earliestBookingDate,latestBookingDate,holidayBlocked};
  if(!Array.isArray(slots)||!slots.some(row=>row.startTime===startTime&&row.available===true))
    throw new ErrorType(409,'BOOKING_SLOT_TAKEN','此會員目前不能預約該時段，請重新選擇。');
  return await rpc({operation:'create',...proposal});
}
