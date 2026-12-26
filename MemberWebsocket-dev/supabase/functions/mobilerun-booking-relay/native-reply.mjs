import {relayTextSha256} from './display-reference.mjs';
// Native authenticated AndroidState, not generated task output. No screen
// contents or member data leave these helpers.
const LINE='jp.naver.line.android';
const resource=(n,id)=>n?.packageName===LINE&&(n.resourceId===LINE+':id/'+id||n.resourceId===id);
function descendants(root,screen,viewports){
  const items=[],stack=[{node:root,depth:0,clip:null,unknown:false}];
  while(stack.length){
    const {node,depth,clip,unknown}=stack.pop();
    if(!node||typeof node!=='object'||depth>40||items.length>=4000)return null;
    items.push(node);
    if(node.children!=null&&!Array.isArray(node.children))return null;
    if(viewports)viewports.set(node,{clip,unknown});
    // Only a positively identified native scroll container may prove that
    // a returned node is clipped out of the visible chat viewport.
    const scroll=Boolean(viewports&&node.packageName===LINE&&node.isScrollable===true);
    const bounds=scroll?bounded(node,screen):null;
    const nextUnknown=unknown||(scroll&&!bounds);
    const nextClip=scroll&&bounds?(clip?intersection(clip,bounds):bounds):clip;
    for(const child of node.children??[])stack.push({node:child,depth:depth+1,clip:nextClip,unknown:nextUnknown});
  }
  return items;
}
function bounded(n,s){const b=n?.boundsInScreen;return n?.isVisibleToUser===true&&n.isEnabled===true&&b&&
  [b.left,b.right,b.top,b.bottom].every(Number.isSafeInteger)&&b.left>=0&&b.top>=0&&b.right<=s.width&&b.bottom<=s.height&&b.right>b.left&&b.bottom>b.top?b:null;}
const contained=(child,parent)=>child.left>=parent.left&&child.right<=parent.right&&child.top>=parent.top&&child.bottom<=parent.bottom;
const intersects=(a,b)=>a.left<b.right&&b.left<a.right&&a.top<b.bottom&&b.top<a.bottom;
const intersection=(a,b)=>({left:Math.max(a.left,b.left),right:Math.min(a.right,b.right),top:Math.max(a.top,b.top),bottom:Math.min(a.bottom,b.bottom)});
const validArea=b=>b.right>b.left&&b.bottom>b.top;
const withinViewport=(view,node,bounds)=>{const v=view.viewports.get(node);return v&&!v.unknown&&(!v.clip||(validArea(v.clip)&&contained(bounds,v.clip)));};
const overlapsViewport=(view,node,bounds)=>{const v=view.viewports.get(node);return v&&!v.unknown&&(!v.clip||(validArea(v.clip)&&intersects(bounds,v.clip)));};
// A proof anchor must be fully bounded, but a duplicate needs only to
// intersect the physical screen and a known viewport. Unknown geometry is
// not evidence of absence. Do not discard clipped nodes using bounded().
function potentiallyVisible(view,node){
  const b=node?.boundsInScreen,v=view.viewports.get(node);
  if(!b||![b.left,b.right,b.top,b.bottom].every(Number.isSafeInteger)||!validArea(b))return true;
  if(!intersects(b,{left:0,top:0,right:view.screen.width,bottom:view.screen.height}))return false;
  return !v||v.unknown||!v.clip||(validArea(v.clip)&&intersects(b,v.clip));
}
function aligned(bounds,screen){
  const center=(bounds.left+bounds.right)/2/screen.width;
  return center<0.48&&bounds.left<screen.width*0.25?'incoming':center>0.52&&bounds.right>screen.width*0.75?'outgoing':null;
}
// Some LINE layouts place the native bubble inside a full-width row. Do not
// guess from the row midpoint: require exactly one native message plus, for
// a reply, one native quote, both visible, contained and aligned to one side.
function rowDirection(bounds,quotes,texts,screen){
  const outer=aligned(bounds,screen);
  if(outer){
    // A row container can span much of the display even when its midpoint
    // leans to one side. Positively opposite native body/quote alignment is
    // incompatible with that direction; uncertainty is never confirmation.
    for(const node of [...quotes,...texts]){
      const child=bounded(node,screen);
      const side=child&&contained(child,bounds)?aligned(child,screen):null;
      if(side&&side!==outer)return null;
    }
    return outer;
  }
  if(bounds.left>screen.width*0.05||bounds.right<screen.width*0.95)return null;
  if(texts.length!==1||quotes.length>1)return null;
  const anchors=[...quotes,texts[0]].map(n=>bounded(n,screen));
  if(anchors.some(b=>!b||!contained(b,bounds)))return null;
  const sides=anchors.map(b=>aligned(b,screen));
  return sides[0]&&sides.every(side=>side===sides[0])?sides[0]:null;
}
function exactLine(text,ref){
  if(typeof text!=='string'||text.length>4200)return false;
  const lines=text.split('\n').filter(line=>/^\s*預約識別碼\s*[：:]/u.test(line));
  return lines.length===1&&lines[0]==='預約識別碼：'+ref&&!text.includes('-----取消預約-----')&&
    /^(?:預約)?日期：\d{4}[-/]\d{2}[-/]\d{2}$/m.test(text)&&/^(?:預約)?時間：\d{2}:\d{2}$/m.test(text);
}
function readScreen(state,chat,onInvalid){
  // Describe only failed invariants. Keep all device and chat values local.
  const reject=reason=>{onInvalid?.(reason);return null;};
  const screen=state?.device_context?.screen_bounds,phone=state?.phone_state;
  if(!phone||typeof phone.packageName!=='string'||!phone.packageName)return reject('state_missing');
  if(phone.packageName!==LINE)return reject('app_mismatch');
  if(phone.keyboardVisible===true)return reject('keyboard_visible');
  if(phone.isEditable===true)return reject('editor_active');
  if(phone.keyboardVisible!==false||phone.isEditable!==false)return reject('input_unknown');
  if(!Number.isSafeInteger(screen?.width)||!Number.isSafeInteger(screen?.height)||screen.width<240||screen.height<320||screen.width>10000||screen.height>10000)return reject('dimensions_invalid');
  const viewports=new Map();
  const nodes=descendants(state.a11y_tree,screen,viewports);if(!nodes)return reject('tree_invalid');
  const view={screen,viewports};
  const headers=nodes.filter(n=>resource(n,'header_title')&&bounded(n,screen));
  if(!headers.length)return reject('header_unavailable');
  if(headers.length!==1)return reject('header_ambiguous');
  if(headers[0].text!==chat)return reject('header_mismatch');
  if(!withinViewport(view,headers[0],headers[0].boundsInScreen))return reject('header_clipped');
  // A visible native quote may physically obscure a target even when the
  // semantic agent omitted it, its reference is different, or its row is
  // ambiguous. Inspect only native hit bounds, not its unrelated contents.
  const quoteHits=nodes.filter(n=>resource(n,'chat_ui_replied_original')).map(node=>({node,bounds:bounded(node,screen)})).filter(hit=>hit.bounds);
  if(quoteHits.some(hit=>viewports.get(hit.node)?.unknown))return reject('viewport_unknown');
  const visibleQuoteHits=quoteHits.filter(hit=>overlapsViewport(view,hit.node,hit.bounds));
  const rows=[];let nativeRows=0,unknownDirections=0;
  for(const node of nodes.filter(n=>resource(n,'chat_ui_row_text_message'))){
    const bounds=bounded(node,screen);if(!bounds)continue;
    if(viewports.get(node)?.unknown)return reject('viewport_unknown');
    nativeRows++;
    const children=descendants(node);if(!children)return reject('tree_invalid');
    const quotes=children.filter(n=>resource(n,'chat_ui_replied_original'));
    const texts=children.filter(n=>resource(n,'chat_ui_message_text'));
    if([...quotes,...texts].some(n=>viewports.get(n)?.unknown))return reject('viewport_unknown');
    const direction=rowDirection(bounds,quotes,texts,screen);
    if(!direction){unknownDirections++;continue;}
    rows.push({bounds,direction,quotes,texts});
  }
  return {...view,rows,nativeRows,unknownDirections,quoteHits:visibleQuoteHits,nodes};
}
function originals(view,ref){return view.rows.filter(row=>row.direction==='outgoing'&&!row.quotes.length&&row.texts.length===1&&
  bounded(row.texts[0],view.screen)&&contained(row.texts[0].boundsInScreen,row.bounds)&&
  overlapsViewport(view,row.texts[0],row.texts[0].boundsInScreen)&&exactLine(row.texts[0].text,ref));}
// The outgoing anchor must be unique among all potentially visible bodies.
// A clipped or opposite-side duplicate need not itself be a valid anchor.
function visibleReferenceBodies(view,ref){
  return view.nodes.filter(n=>resource(n,'chat_ui_message_text')&&exactLine(n.text,ref)&&potentiallyVisible(view,n));
}
// A native preview selects a tap, never the booking. A clipped preview
// must show a matching prefix and explicit ellipsis. Keep the visible text
// in memory only, to reject jumps to an adjacent, unrelated original.
function previewForJump(text,ref){
  if(typeof text!=='string'||text.length>4200||text.includes('-----取消預約-----'))return null;
  const clipped=/(?:…|[.]{3})$/u.test(text);
  const visible=clipped?text.replace(/(?:…|[.]{3})$/u,''):text;
  const codes=visible.split('\n').filter(line=>/^\s*預約識別碼\s*[：:]/u.test(line));
  if(codes.length!==1||!codes[0].startsWith('預約識別碼：'))return null;
  const code=codes[0].slice('預約識別碼：'.length);
  if(code===ref)return {visible,partialId:false,prefix:clipped||visible===codes[0]};
  if(!clipped||code.length<8||!ref.startsWith(code)||!visible.endsWith(codes[0]))return null;
  return {visible,partialId:true,prefix:true};
}
const bookingBodies=view=>view.nodes.filter(n=>resource(n,'chat_ui_message_text')&&typeof n.text==='string'&&
  /預約識別碼[：:]|-----取消預約-----/.test(n.text)&&potentiallyVisible(view,n));
function relevantQuotes(view,ref){
  return view.nodes.filter(n=>resource(n,'chat_ui_replied_original')&&potentiallyVisible(view,n)&&
    descendants(n)?.some(c=>resource(c,'chat_ui_content_text')&&typeof c.text==='string'&&
      (c.text.includes(ref)||previewForJump(c.text,ref))));
}
function quoteTargetDetails(view,ref,checkText,jumpStage=null,verifiedReply=null){
  const awaitingJump=jumpStage==='before';
  const rejected=reason=>({target:null,reason});
  if(!view)return rejected('screen_invalid');
  if(awaitingJump&&bookingBodies(view).some(n=>n.text.includes(ref)))return rejected('original_already_visible');
  const visibleOriginals=originals(view,ref);
  const sameRefMessages=visibleReferenceBodies(view,ref);
  const cites=text=>jumpStage?Boolean(previewForJump(text,ref)):exactLine(text,ref);
  // A shorter second card may contradict a full one in either flow.
  const sameRefQuotes=relevantQuotes(view,ref);
  if(sameRefMessages.length&&!visibleOriginals.length)return rejected('original_already_visible');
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
    if(!cites(contents[0].text)){failures.add('reference_not_exact');continue;}
    if(!withinViewport(view,quote,qb)||!withinViewport(view,reply,rb)||!withinViewport(view,contents[0],cb)){
      // A partially visible exact duplicate remains ambiguous; a quote
      // demonstrably outside the viewport cannot obscure a visible target.
      failures.add(overlapsViewport(view,quote,qb)?'ambiguous_target':'quote_geometry_invalid');continue;
    }
    if(view.quoteHits.some(hit=>hit.node!==quote&&intersects(hit.bounds,qb))){failures.add('ambiguous_target');continue;}
    matches.push({point:{x:Math.round((qb.left+qb.right)/2),y:Math.round((qb.top+qb.bottom)/2)},original:contents[0].text,reply:reply.text,quote,row});
  }
  // An exact matching quote excluded for physical overlap still counts as
  // ambiguous evidence for this reference; never let a second clear copy win.
  if(failures.has('ambiguous_target'))return rejected('ambiguous_target');
  if(matches.length>1||sameRefQuotes.length>1){
    // Only a server-bound original with independent, fully visible incoming
    // replies can disambiguate two quotes. Phrasing alone never grants a tap.
    const chosen=matches.filter(m=>m.reply===verifiedReply);
    if(jumpStage!=='collect'||!verifiedReply||chosen.length!==1||visibleOriginals.length||
       matches.length!==sameRefQuotes.length||matches.some(m=>m.original!==chosen[0].original||
         !sameRefQuotes.includes(m.quote)||!withinViewport(view,m.quote,m.quote.boundsInScreen)||
         matches.some(other=>other!==m&&intersects(m.row.bounds,other.row.bounds))))return rejected('ambiguous_target');
    matches.splice(0,matches.length,chosen[0]);
  }
  if(visibleOriginals.length){
    // A co-visible proof is a separate, stronger structural match, NOT a
    // successful jump. The native quotation card and the independently
    // rendered full outgoing message must be distinct, fully visible,
    // unique, ordered, and identical in full. A copied plain text, any
    // partial/duplicate native anchor or mismatched body stays unverified.
    if(matches.length!==1||visibleOriginals.length!==1)return rejected('original_already_visible');
    const match=matches[0],original=visibleOriginals[0],body=original.texts[0];
    if(sameRefQuotes.length!==1||sameRefQuotes[0]!==match.quote||sameRefMessages.length!==1||sameRefMessages[0]!==body||
      !withinViewport(view,body,body.boundsInScreen)||!withinViewport(view,match.quote,match.quote.boundsInScreen)||
      original.bounds.bottom>match.row.bounds.top||intersects(original.bounds,match.row.bounds)||(jumpStage!=='after'&&body.text!==match.original))
      return rejected('original_already_visible');
    // In the capture path co-visibility locates the quote only. Remember
    // the position of this exact outgoing body to reject a no-op tap.
    if(jumpStage==='collect')return {target:{point:match.point,original:match.original,
      reply:match.reply,prior:{...body.boundsInScreen}},reason:'unique_target'};
    return {target:null,directVerified:true,directEvidence:{original:match.original,reply:match.reply},reason:'co_visible_verified'};
  }
  if(matches.length===1){
    const {point,original,quote}=matches[0];
    if(awaitingJump){
      if(sameRefQuotes.length!==1||sameRefQuotes[0]!==quote)return rejected('ambiguous_target');
      return {target:{point,preview:previewForJump(original,ref),quoteText:original,reply:matches[0].reply},reason:'unique_target'};
    }
    return {target:{point,original,reply:matches[0].reply},reason:'unique_target'};
  }
  // Fixed reason only. This diagnostic never includes text, coordinates,
  // raw UI or counts from unrelated messages in a logged failure.
  return rejected(['ambiguous_target','reference_not_exact','quote_content_invalid','reply_text_invalid','quote_geometry_invalid','quote_shape_invalid'].find(x=>failures.has(x))??'no_incoming_quote');
}
// LINE may keep leading or trailing spaces trimmed by the task provider.
// Never normalize the identifier, inner text, punctuation or control bytes.
const sameReply=(native,reported)=>typeof native==='string'&&native.length<=300&&
  native.replace(/^[ 　]+|[ 　]+$/gu,'')===reported;
export function nativeJumpProof(state,chat,ref,replyText,onInvalid){
  return quoteTargetDetails(readScreen(state,chat,onInvalid),ref,text=>sameReply(text,replyText),'before');
}
export function nativeQuoteProof(state,chat,ref,replyText,onInvalid){
  const proof=quoteTargetDetails(readScreen(state,chat,onInvalid),ref,text=>sameReply(text,replyText));
  return {reason:proof.reason,target:proof.directVerified===true?{directVerified:true,...proof.directEvidence}:proof.target};
}
export function nativeQuoteTarget(state,chat,ref,replyText){
  return nativeQuoteProof(state,chat,ref,replyText).target;
}

// Strictly private diagnostic: unique incoming native quote of the exact
// authorized reference, independent of a generated model text. The original
// body is used only in memory for the after-jump comparison.
export function nativeDiagnosticTarget(state,chat,ref){
  const view=readScreen(state,chat);
  const proof=quoteTargetDetails(view,ref,text=>typeof text==='string'&&text.trim().length>0&&text.length<=300&&!/[\u0000-\u001f\u007f]/.test(text));
  return {rawStructureOk:Boolean(view),...proof};
}
export function nativeDiagnosticOriginal(state,chat,ref,target,onInvalid){
  const view=readScreen(state,chat,onInvalid);if(!view||!target)return {verified:false,reason:'original_screen_invalid'};
  const matches=originals(view,ref);
  if(matches.length===0)return {verified:false,reason:'original_not_found'};
  const bodies=visibleReferenceBodies(view,ref);
  if(matches.length!==1||bodies.length!==1||bodies[0]!==matches[0].texts[0])return {verified:false,reason:'ambiguous_original'};
  if(!withinViewport(view,matches[0].texts[0],matches[0].texts[0].boundsInScreen))return {verified:false,reason:'original_not_found'};
  const body=matches[0].texts[0];
  if(bookingBodies(view).some(n=>n!==body&&(target.preview?.partialId||n.text.includes(ref))))
    return {verified:false,reason:'ambiguous_original'};
  if(target.preview){
    // exactLine above requires one entire identifier line from a new
    // outgoing booking. Never fill missing characters from the scope.
    const matchesPreview=target.preview.prefix?body.text.startsWith(target.preview.visible):body.text===target.preview.visible;
    if(!matchesPreview)return {verified:false,reason:'original_content_mismatch'};
  }else if(body.text!==target.original)return {verified:false,reason:'original_content_mismatch'};
  // In both flows a quote remaining after the jump must be the same card
  // and reply. A newly visible refusal or duplicate invalidates the proof.
  if(relevantQuotes(view,ref).length){
    const remaining=quoteTargetDetails(view,ref,text=>text===target.reply,'after');
    if(!remaining.directVerified||remaining.directEvidence.original!==(target.quoteText??target.original))
      return {verified:false,reason:'ambiguous_original'};
  }
  return {verified:true,reason:'original_verified'};
}
export function nativeQuoteOriginal(state,chat,ref,target){
  return nativeDiagnosticOriginal(state,chat,ref,target).verified;
}

// A same-room queue exception must use a freshly read native header, not a model echo.
export const nativeRoomMatches=(state,chat)=>readScreen(state,chat)!==null;

// The server selects one already-authorized delivery, never a code typed by
// a user or proposed by a model. Keep this collection path separate from
// the legacy preview and co-visible diagnostics.
const collectionSuccess=text=>typeof text==='string'&&/^(?:確認預約|預約成功|已幫您登記|已確認預約|已安排好了|已登記完成|幫您安排好了|已登記|確認)$/u.test(text);
export function collectionQuote(state,scope,verifiedReply=null) {
  const view=readScreen(state,scope.chat);
  if(!view)return null;
  const {target}=quoteTargetDetails(view,scope.displayCode,collectionSuccess,'collect',verifiedReply);
  if(verifiedReply!==null&&target?.reply!==verifiedReply)return null;
  if(!target||/(?:…|[.]{3})$/u.test(target.original))return null;
  const quoteText=target.original;
  // The parser also sees clipped rows outside the normal anchors. Never
  // ignore a second visible ref, a clipped original, or a cancellation.
  const bodies=bookingBodies(view).filter(n=>n.text.includes(scope.displayCode));
  if(bodies.length!==(target.prior?1:0)||(!verifiedReply&&relevantQuotes(view,scope.displayCode).length!==1))return null;
  const lines=quoteText.split('\n');
  const date=lines.filter(s=>/^(?:預約)?日期[：:]/.test(s));
  const time=lines.filter(s=>/^(?:預約)?時間[：:]/.test(s));
  if(!exactLine(quoteText,scope.displayCode)||date.length!==1||time.length!==1||
    date[0].split('：')[1]?.replaceAll('/','-')!==scope.bookingDate||
    time[0].split('：')[1]!==scope.startTime)return null;
  return {...target,quoteText};
}

// A matching post-tap body must be fully visible, distinct from a quote,
// and byte-for-byte identical to the server's original submission.
export function collectionOriginal(state,scope,target) {
  if(!nativeDiagnosticOriginal(state,scope.chat,scope.displayCode,target).verified)return false;
  if(!target.prior)return true;
  const [row]=originals(readScreen(state,scope.chat),scope.displayCode);
  const current=row.texts[0].boundsInScreen,prior=target.prior;
  // An unchanged image with the quote hidden or a few pixels of layout
  // jitter is insufficient. Movement is necessary, never confirmation.
  return current.left===prior.left&&current.right===prior.right&&
    current.bottom-current.top===prior.bottom-prior.top&&
    Math.abs(current.top-prior.top)>=(prior.bottom-prior.top)/2;
}

// Only a unique LINE list containing the chat rows can supply gesture
// geometry. A second scroll surface or floating row invalidates navigation.
export function collectionList(state,scope){
  const view=readScreen(state,scope.chat);
  if(!view||!view.rows.length)return null;
  const lists=view.nodes.filter(n=>n.packageName===LINE&&n.isScrollable===true);
  if(lists.length!==1)return null;
  const list=lists[0],bounds=bounded(list,view.screen);
  const header=view.nodes.find(n=>resource(n,'header_title')&&bounded(n,view.screen));
  if(!bounds||bounds.top<header.boundsInScreen.bottom||bounds.bottom-bounds.top<240||
    bounds.right-bounds.left<view.screen.width*.7||!withinViewport(view,list,bounds))return null;
  const children=new Set(descendants(list));
  if(view.nodes.some(n=>['chat_ui_row_text_message','chat_ui_replied_original','chat_ui_message_text'].some(id=>resource(n,id))&&!children.has(n)))return null;
  const quotes=relevantQuotes(view,scope.displayCode);
  let reveal=null;
  if(quotes.length===1){
    const q=quotes[0],box=bounded(q,view.screen);
    const row=view.rows.find(r=>r.direction==='incoming'&&r.quotes.length===1&&r.quotes[0]===q&&r.texts.length===1);
    const contents=descendants(q).filter(n=>resource(n,'chat_ui_content_text'));
    const reply=row?.texts[0],rb=bounded(reply,view.screen);
    if(box&&row&&rb&&box.top<bounds.top&&box.bottom>bounds.top&&box.bottom<=rb.top&&
       contained(box,row.bounds)&&contained(rb,row.bounds)&&contained(rb,bounds)&&
       contents.length===1&&exactLine(contents[0].text,scope.displayCode)&&collectionSuccess(reply.text)&&
       !view.quoteHits.some(hit=>hit.node!==q&&intersects(box,hit.bounds))){
      reveal={body:contents[0].text,reply:reply.text,top:box.top};
    }
  }
  return {bounds,reveal};
}

// Observations for a human reviewer only. The location comes from a
// validated LINE node, never from supplied coordinates or a display name.
function unobscured(view,node,box,body=null){
  // An image or an empty floating view can cover the text too. Exclude only
  // the exact leaf and its structural ancestors, never arbitrary LINE nodes.
  if(node.children?.length||node.isPassword===true||
    (node.contentDescription&&node.contentDescription!==node.text))return false;
  const path=new Set([node]);
  for(let i=view.nodes.length-1;i>=0;i--){
    const ancestor=view.nodes[i];
    if(!ancestor.children?.some(child=>path.has(child)))continue;
    if(ancestor!==body&&(ancestor.text||ancestor.contentDescription))return false;
    if(ancestor.packageName&&ancestor.packageName!==LINE)return false;
    path.add(ancestor);
  }
  return !view.nodes.some(other=>{
    if(path.has(other)||other.isVisibleToUser===false)return false;
    const b=other.boundsInScreen;
    return !b||![b.left,b.right,b.top,b.bottom].every(Number.isSafeInteger)||!validArea(b)||intersects(b,box);
  });
}

export function manualQuoteChoices(state,scope){
  const view=readScreen(state,scope.chat);
  if(!view)return [];
  const refs=relevantQuotes(view,scope.displayCode);
  if(!refs.length||refs.length>2)return [];
  const choices=[];
  for(const quote of refs){
    const row=view.rows.find(r=>r.quotes.length===1&&r.quotes[0]===quote);
    if(row?.direction!=='incoming'||row.texts.length!==1)return [];
    const reply=row.texts[0];
    if(!collectionSuccess(reply.text)||choices.some(c=>c.reply===reply.text))return [];
    // Two distinct visible wordings may each select their own disjoint row.
    // Each still needs its own permit, claim, tap and observed original.
    const target=collectionQuote(state,scope,refs.length===1?null:reply.text);
    const box=bounded(reply,view.screen),qb=bounded(quote,view.screen);
    if(!target||!box||!qb||target.reply!==reply.text||target.point.x!==Math.round((qb.left+qb.right)/2)||
       target.point.y!==Math.round((qb.top+qb.bottom)/2)||!unobscured(view,reply,box))return [];
    const [content]=descendants(quote).filter(n=>resource(n,'chat_ui_content_text'));
    if(!content||!unobscured(view,content,qb))return [];
    choices.push({...target,box:{...box},quoteBox:{...qb}});
  }
  return choices;
}

export async function manualOriginalBand(state,scope,target){
  if(!collectionOriginal(state,scope,target))return null;
  const view=readScreen(state,scope.chat);
  const body=originals(view,scope.displayCode)[0].texts[0];
  // Rehash the complete post-tap outgoing text on BOTH native reads. The
  // quote's digest and a matching header/date do not authenticate this node.
  if(await relayTextSha256(body.text)!==scope.messageSha256)return null;
  const lines=body.text.split('\n');
  if(lines.length<5||lines[0]!=='預約識別碼：'+scope.displayCode||lines[1]!==''||
    lines[2]!=='預約日期：'+scope.bookingDate||lines[3]!=='預約時間：'+scope.startTime)return null;

  // A multiline Android text rectangle says nothing about the height of its
  // first line. Wrapping, scaling and clipping invalidate any proportional
  // crop. Require a separately bounded reference leaf and a disjoint native
  // remainder accounting for every other line. Never synthesize either.
  if(body.children?.length!==2||body.isPassword===true)return null;
  const [heading,rest]=body.children;
  const box=body.boundsInScreen,band=bounded(heading,view.screen),tail=bounded(rest,view.screen);
  if(heading.packageName!==LINE||rest.packageName!==LINE||heading.text!==lines[0]||
    rest.text!==lines.slice(2).join('\n')||!rest.text||rest.children?.length||
    !band||!tail||!contained(band,box)||!contained(tail,box)||
    band.bottom-band.top<12||band.bottom>=tail.top||
    !withinViewport(view,heading,band)||!withinViewport(view,rest,tail)||
    !unobscured(view,heading,band,body))return null;
  const {left,top,right,bottom}=band;
  return {left,top,right,bottom};
}
