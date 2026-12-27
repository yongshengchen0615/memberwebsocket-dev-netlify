// Documented AndroidState tree, synthetic content only. Compact live UI
// matched these native LINE resource IDs during the authorized 09:09 test.
const PKG='jp.naver.line.android';
const screen=(children,chat)=>({phone_state:{packageName:PKG,keyboardVisible:false,isEditable:false},device_context:{screen_bounds:{width:1080,height:2400}},a11y_tree:{children:[
 native('header_title',chat,[100,75,900,170]),...children]}});
function native(id,text,bounds,children=[],extra={}){return {packageName:PKG,resourceId:PKG+':id/'+id,text,className:'android.widget.TextView',boundsInScreen:{left:bounds[0],top:bounds[1],right:bounds[2],bottom:bounds[3]},isVisibleToUser:true,isEnabled:true,isClickable:true,children,...extra};}

// Structural matching only. These AndroidState descriptions are synthetic,
// not a claim that the live LINE build exposes a canonical sent body.
async function nativeBatch(size,room,references){
 const {nativeQuoteSourceHints:match}=await import('../../supabase/functions/mobilerun-booking-relay/native-reply.mjs');
 const {formatRelayBooking}=await import('../../supabase/functions/mobilerun-booking-relay/queue.mjs');
 const sources=Array.from({length:size},(_,i)=>{
  const reference=references?references[i]:'c7b8801d-'+(16+i).toString(16)+'70-4fbe-a53d-77a82d019e61';
  const original=formatRelayBooking({replyReference:reference,eventKind:'created',reference:'TEST-11223344',
   bookingDate:'2030-01-20',startTime:'12:20',partySize:1,name:'合成會員',phone:'0900000000',
   participants:[{position:1,items:[{serviceTitle:'測試項目',quantity:1}]}]},
   {frontdeskFormat:true,ordinaryFormat:true,allowContact:true});
  return {reference,original};
 });
 const row=(i,position=0,reply='確認預約')=>{
  const y=200+position*205, original=sources[i].original;
  return native('chat_ui_row_text_message','',[10,y,680,y+198],[
   native('chat_ui_replied_original','',[20,y+4,660,y+109],[
    native('chat_ui_content_text',original,[30,y+8,650,y+100])]),
   native('chat_ui_message_text',reply,[20,y+115,600,y+188],[],{contentDescription:original})]);
 };
 return {sources,row,read:(rows,input=sources,chat=room)=>match(screen(rows,chat),room,input),match};
}
module.exports={native,screen,nativeBatch,PKG};
