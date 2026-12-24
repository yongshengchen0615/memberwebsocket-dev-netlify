// Native authenticated AndroidState, not generated task output. No screen
// contents or member data leave these helpers.
const LINE='jp.naver.line.android';
const resource=(n,id)=>n?.packageName===LINE&&(n.resourceId===LINE+':id/'+id||n.resourceId===id);
function descendants(root){
  const items=[],stack=[{node:root,depth:0}];
  while(stack.length){
    const {node,depth}=stack.pop();
    if(!node||typeof node!=='object'||depth>40||items.length>=4000)return null;
    items.push(node);
    if(node.children!=null&&!Array.isArray(node.children))return null;
    for(const child of node.children??[])stack.push({node:child,depth:depth+1});
  }
  return items;
}
function bounded(n,s){const b=n?.boundsInScreen;return n?.isVisibleToUser===true&&n.isEnabled===true&&b&&
  [b.left,b.right,b.top,b.bottom].every(Number.isSafeInteger)&&b.left>=0&&b.top>=0&&b.right<=s.width&&b.bottom<=s.height&&b.right>b.left&&b.bottom>b.top?b:null;}
const contained=(child,parent)=>child.left>=parent.left&&child.right<=parent.right&&child.top>=parent.top&&child.bottom<=parent.bottom;
const intersects=(a,b)=>a.left<b.right&&b.left<a.right&&a.top<b.bottom&&b.top<a.bottom;
function aligned(bounds,screen){
  const center=(bounds.left+bounds.right)/2/screen.width;
  return center<0.48&&bounds.left<screen.width*0.25?'incoming':center>0.52&&bounds.right>screen.width*0.75?'outgoing':null;
}
// Some LINE layouts place the native bubble inside a full-width row. Do not
// guess from the row midpoint: require exactly one native message plus, for
// a reply, one native quote, both visible, contained and aligned to one side.
function rowDirection(bounds,quotes,texts,screen){
  const outer=aligned(bounds,screen);
  if(outer)return outer;
  if(bounds.left>screen.width*0.05||bounds.right<screen.width*0.95)return null;
  if(texts.length!==1||quotes.length>1)return null;
  const anchors=[...quotes,texts[0]].map(n=>bounded(n,screen));
  if(anchors.some(b=>!b||!contained(b,bounds)))return null;
  const sides=anchors.map(b=>aligned(b,screen));
  return sides[0]&&sides.every(side=>side===sides[0])?sides[0]:null;
}
function exactLine(text,ref){
  if(typeof text!=='string'||text.length>4200)return false;
  const lines=text.split('\n').filter(line=>/^預約識別碼[：:]/.test(line));
  return lines.length===1&&lines[0]==='預約識別碼：'+ref&&!text.includes('-----取消預約-----')&&
    /^(?:預約)?日期：\d{4}[-/]\d{2}[-/]\d{2}$/m.test(text)&&/^(?:預約)?時間：\d{2}:\d{2}$/m.test(text);
}
function readScreen(state,chat){
  const screen=state?.device_context?.screen_bounds;
  if(state?.phone_state?.packageName!==LINE||state.phone_state.keyboardVisible!==false||state.phone_state.isEditable!==false||
    !Number.isSafeInteger(screen?.width)||!Number.isSafeInteger(screen?.height)||screen.width<240||screen.height<320||screen.width>10000||screen.height>10000)return null;
  const nodes=descendants(state.a11y_tree);if(!nodes)return null;
  const headers=nodes.filter(n=>resource(n,'header_title')&&bounded(n,screen));
  if(headers.length!==1||headers[0].text!==chat)return null;
  // A visible native quote may physically obscure a target even when the
  // semantic agent omitted it, its reference is different, or its row is
  // ambiguous. Inspect only native hit bounds, not its unrelated contents.
  const quoteHits=nodes.filter(n=>resource(n,'chat_ui_replied_original')).map(node=>({node,bounds:bounded(node,screen)})).filter(hit=>hit.bounds);
  const rows=[];let nativeRows=0,unknownDirections=0;
  for(const node of nodes.filter(n=>resource(n,'chat_ui_row_text_message'))){
    const bounds=bounded(node,screen);if(!bounds)continue;
    nativeRows++;
    const children=descendants(node);if(!children)return null;
    const quotes=children.filter(n=>resource(n,'chat_ui_replied_original'));
    const texts=children.filter(n=>resource(n,'chat_ui_message_text'));
    const direction=rowDirection(bounds,quotes,texts,screen);
    if(!direction){unknownDirections++;continue;}
    rows.push({bounds,direction,quotes,texts});
  }
  return {screen,rows,nativeRows,unknownDirections,quoteHits};
}
function originals(view,ref){return view.rows.filter(row=>row.direction==='outgoing'&&!row.quotes.length&&row.texts.length===1&&
  bounded(row.texts[0],view.screen)&&contained(row.texts[0].boundsInScreen,row.bounds)&&exactLine(row.texts[0].text,ref));}
function quoteTargetDetails(view,ref,checkText){
  const rejected=reason=>({target:null,reason});
  if(!view)return rejected('screen_invalid');
  if(originals(view,ref).length)return rejected('original_already_visible');
  if(!view.nativeRows)return rejected('no_native_rows');
  const matches=[],failures=new Set();
  const incoming=view.rows.filter(row=>row.direction==='incoming'&&row.quotes.length);
  if(!incoming.length)return rejected(view.unknownDirections?'direction_undetermined':'no_incoming_quote');
  for(const row of incoming){
    if(row.quotes.length!==1||row.texts.length!==1){failures.add('quote_shape_invalid');continue;}
    const quote=row.quotes[0],reply=row.texts[0];
    const qb=bounded(quote,view.screen),rb=bounded(reply,view.screen);
    if(!qb||!rb||!contained(qb,row.bounds)||!contained(rb,row.bounds)||qb.bottom>rb.top){failures.add('quote_geometry_invalid');continue;}
    if(!checkText(reply.text)){failures.add('reply_text_invalid');continue;}
    const contents=descendants(quote)?.filter(n=>resource(n,'chat_ui_content_text'))??[];
    if(contents.length!==1){failures.add('quote_content_invalid');continue;}
    const cb=bounded(contents[0],view.screen);
    if(!cb||!contained(cb,qb)){failures.add('quote_geometry_invalid');continue;}
    if(!exactLine(contents[0].text,ref)){failures.add('reference_not_exact');continue;}
    if(view.quoteHits.some(hit=>hit.node!==quote&&intersects(hit.bounds,qb))){failures.add('ambiguous_target');continue;}
    matches.push({point:{x:Math.round((qb.left+qb.right)/2),y:Math.round((qb.top+qb.bottom)/2)},original:contents[0].text});
  }
  // An exact matching quote excluded for physical overlap still counts as
  // ambiguous evidence for this reference; never let a second clear copy win.
  if(matches.length>1||failures.has('ambiguous_target'))return rejected('ambiguous_target');
  if(matches.length===1)return {target:matches[0],reason:'unique_target'};
  // Fixed reason only. This diagnostic never includes text, coordinates,
  // raw UI or counts from unrelated messages in a logged failure.
  return rejected(['ambiguous_target','reference_not_exact','quote_content_invalid','reply_text_invalid','quote_geometry_invalid','quote_shape_invalid'].find(x=>failures.has(x))??'no_incoming_quote');
}
export function nativeQuoteTarget(state,chat,ref,replyText){
  return quoteTargetDetails(readScreen(state,chat),ref,text=>text===replyText).target;
}

// Strictly private diagnostic: unique incoming native quote of the exact
// authorized reference, independent of a generated model text. The original
// body is used only in memory for the after-jump comparison.
export function nativeDiagnosticTarget(state,chat,ref){
  const view=readScreen(state,chat);
  const proof=quoteTargetDetails(view,ref,text=>typeof text==='string'&&text.trim().length>0&&text.length<=300&&!/[\u0000-\u001f\u007f]/.test(text));
  return {rawStructureOk:Boolean(view),...proof};
}
export function nativeDiagnosticOriginal(state,chat,ref,target){
  const view=readScreen(state,chat);if(!view||!target)return {verified:false,reason:'original_screen_invalid'};
  const matches=originals(view,ref);
  if(matches.length===0)return {verified:false,reason:'original_not_found'};
  if(matches.length!==1)return {verified:false,reason:'ambiguous_original'};
  if(matches[0].texts[0].text!==target.original)return {verified:false,reason:'original_content_mismatch'};
  return {verified:true,reason:'original_verified'};
}
export function nativeQuoteOriginal(state,chat,ref,target){
  return nativeDiagnosticOriginal(state,chat,ref,target).verified;
}

// A same-room queue exception must use a freshly read native header, not a model echo.
export const nativeRoomMatches=(state,chat)=>readScreen(state,chat)!==null;
