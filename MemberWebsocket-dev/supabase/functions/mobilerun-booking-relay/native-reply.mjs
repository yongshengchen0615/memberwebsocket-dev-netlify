import {relayHeading,relayTextSha256} from './display-reference.mjs';
import {isOaConfirmation} from './oa-confirmation.mjs';
import {validRelayDestination} from '../_shared/mobilerun-route-input.mjs';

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
// Do not navigate away from a draft even with the soft keyboard hidden.
export function nativeChatInputIdle(state){
  const phone=state?.phone_state;
  if(!phone?.packageName||phone.keyboardVisible!==false||phone.isEditable!==false||
    state.truncated||state.byteTruncated||state.deadTree||state.hasMore)return false;
  const nodes=descendants(state.a11y_tree);
  return Boolean(nodes?.length)&&nodes.every(n=>!n.truncated&&!n.hasMore&&
    (!(n.isEditable||n.className==='android.widget.EditText')||
      (!n.isFocused&&(n.text==null||n.text===''||n.isShowingHintText===true))));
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
    rows.push({node,bounds,direction,quotes,texts});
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
function quoteTargetDetails(view,ref,checkText,jumpStage=null){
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
  if(matches.length>1||sameRefQuotes.length>1||failures.has('ambiguous_target'))return rejected('ambiguous_target');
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

// The OA description can be clipped even when its native child contains
// the full text. Neither the preview nor its display name identifies a room.
const completeOaText=text=>!/…|\.\.\./u.test(text)&&/\n預約項目：[^\n]+\n預約技師：[^\n]+$/u.test(text);
function oaQuotePreview(quote,reply,anchor,original,future=false){
  if(quote.children?.length!==1||quote.children[0]!==anchor||
     (quote.text!=null&&quote.text!=='')||
     quote.className!=='android.widget.LinearLayout'||anchor.className!=='android.widget.TextView'||
     reply.className!=='android.widget.TextView'||quote.contentDescription!==reply.contentDescription||
     !completeOaText(original))return false;
  const description=Array.from('回覆預約通知用的訊息。預約通知用的原始訊息：'+original);
  return description.length>120?quote.contentDescription===description.slice(0,119).join('')+'…':
    future&&quote.contentDescription===description.join('');
}

// A structural filter, never a receipt or an authorization. The caller must
// supply the actual sent originals from a trusted source, NOT rebuild them
// from today's profile or from the UI. Nothing here taps, sends or wakes.
// The retired recognition worker has no path to consume these hints.
export function nativeQuoteSourceHints(state,chat,sources){
  return readQuoteRows(state,chat,sources,false).map(row=>row.reference);
}

// For a sent job the original is already cleared. Collect an untrusted
// observation from the native tree, never from a reconstructed booking.
// A digest only becomes comparable in the private SQL check against the
// original submission, route and task. Never log or persist this output.
export async function nativeSubmissionDigests(state,chat,references){
  if(!Array.isArray(references)||references.length>20)return [];
  const rows=readQuoteRows(state,chat,references.map(reference=>({reference})),true);
  return digestRows(rows);
}
function digestRows(rows){
  return Promise.all(rows.map(async ({reference,original})=>({
    reference,messageSha256:await relayTextSha256(original),
  })));
}

// Two independently fetched AndroidStates must each contain the pair. The
// title and bubble geometry cannot establish the OA's identity or distinguish
// an identical replacement. Check room authority and the sent binding outside
// this parser. Never persist the observations or use them to drive a tap.
export async function nativeOaPairDigests(first,second,chat,references){
  if(!Array.isArray(references)||references.length>20||first===second)return [];
  return digestRows(stableOaRows(first,second,chat,references,{seen:new WeakSet()}));
}

// The model decides only meaning. The trusted caller supplies its exact
// observed reply alongside the decision; neither the model nor a display
// code can provide the original message, merchant, or recipient.
export async function nativeLlmPairDigests(first,second,chat,decisions){
  if(first===second||!Array.isArray(decisions)||!decisions.length||decisions.length>20)return [];
  const approved=new Map();
  const seen=new Set();
  for(const row of decisions){
    if(!row||typeof row!=='object'||Array.isArray(row)||Object.keys(row).length!==3||
      !['reference','replyText','intent'].every(key=>Object.hasOwn(row,key))||
      !relayHeading({eventKind:'created',replyReference:row.reference})||seen.has(row.reference)||
      !['confirmed','not_confirmed','uncertain'].includes(row.intent)||
      typeof row.replyText!=='string'||!row.replyText.trim()||row.replyText.length>300||
      !row.replyText.isWellFormed()||/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(row.replyText))return [];
    seen.add(row.reference);
    if(row.intent==='confirmed')approved.set(row.reference,row.replyText);
  }
  if(!approved.size)return [];
  // Retain the independent native shape, full original and two-read
  // checks. Compare the exact reply, not the output of a string matcher.
  return digestRows(stableOaRows(first,second,chat,[...approved.keys()],{
    seen:new WeakSet(),acceptReply:(reference,text)=>approved.get(reference)===text
  }));
}

function stableOaRows(first,second,chat,references,checks){
  const sources=references.map(reference=>({reference}));
  const before=readQuoteRows(first,chat,sources,true,checks);
  if(!before.length)return [];
  const after=readQuoteRows(second,chat,sources,true,checks);
  return before.filter(a=>after.some(b=>a.reference===b.reference&&a.original===b.original&&
    a.reply===b.reply&&a.clipped===b.clipped&&a.preview===b.preview&&a.location===b.location));
}

function jumpQuote(first,second,chat,references,seen){
  if(!Array.isArray(references)||references.length!==1)return null;
  return stableOaRows(first,second,chat,references,{seen,quoteOnly:true})[0]??null;
}

// A single candidate for an independently supervised navigation. This point
// is derived from the actual native quote, never supplied by an observer.
// No authority to navigate, device interaction or confirmation is implied.
export async function nativeOaJumpTarget(first,second,chat,references){
  const target=jumpQuote(first,second,chat,references,new WeakSet());
  if(!target)return null;
  return {point:target.point,reference:target.reference,messageSha256:await relayTextSha256(target.original)};
}

// Recheck the pre-jump observations instead of accepting a supplied point,
// hash or success flag. An original already present before, or missing after,
// cannot establish a transition. Only the normal sent-binding input leaves.
export async function nativeOaJumpDigests(first,second,after1,after2,chat,references){
  const seen=new WeakSet();
  const target=jumpQuote(first,second,chat,references,seen);
  if(!target)return [];
  const landed=stableOaRows(after1,after2,chat,references,{seen,target});
  return digestRows(landed.filter(r=>r.frame===target.frame&&r.original===target.original&&
    (r.reply===undefined||(r.reply===target.reply&&r.clipped===target.clipped))));
}

function pairParents(state,view,seen,dialogueOnly=false){
  if(state.truncated||state.hasMore||state.nodes!=null)return null;
  const parents=new Map();
  // Nodes are visited parent-first. Captions and banners outside the
  // dialogue are neither delivery failures nor duplicate booking codes.
  // Keep detached native message nodes in scope for duplicate checks.
  if(dialogueOnly)view.dialogue=new Set();
  for(const n of view.nodes){
    // JSON trees have neither shared subtrees nor back edges. A second
    // wrapper around the same observations cannot stand in for a reread.
    if(seen.has(n)||n.truncated||n.hasMore||
       [n.resourceId,n.className,n.text,n.contentDescription].some(v=>v!=null&&typeof v!=='string'))return null;
    seen.add(n);
    for(const child of n.children??[])parents.set(child,n);
    if(dialogueOnly){
      if(view.dialogue.has(parents.get(n))||resource(n,'chat_ui_message_list')||resource(n,'chat_ui_row_text_message')||
        resource(n,'chat_ui_message_text')||resource(n,'chat_ui_content_text')||resource(n,'chat_ui_replied_original'))
        view.dialogue.add(n);
    }
    if(/(?:error|fail|sending|pending|progress|retry|resend|unsent)/i.test(n.resourceId))return null;
    if((!dialogueOnly||view.dialogue.has(n))&&[n.text,n.contentDescription].some(t=>typeof t==='string'&&
        /(?:傳送|發送|送出)(?:中|失敗)|(?:未|無法|重新)(?:傳送|發送|送出)|\b(?:sending|failed|unsent|retry|resend)\b/i.test(t)))return null;
  }
  return parents;
}

// A native timestamp is outside the text bubble, but can share its
// full-width row. It never provides booking information or identity.
function rowClock(view,row){
  const clocks=row.node.children?.filter(n=>resource(n,'chat_ui_message_time'))??[];
  if(clocks.length!==1)return null;
  const [n]=clocks,b=bounded(n,view.screen);
  if(!b||!contained(b,row.bounds)||!withinViewport(view,n,b)||n.isEditable||n.children?.length||
    n.className!=='android.widget.TextView'||n.contentDescription||typeof n.text!=='string'||
    !/^(?:[01]?\d|2[0-3]):[0-5]\d$/u.test(n.text))return null;
  return [...row.quotes,...row.texts].every(item=>bounded(item,view.screen)&&!intersects(b,item.boundsInScreen))?n:null;
}
function oaOriginal(view,code,original,future=false){
  const outgoing=originals(view,code);
  if(outgoing.length!==1)return null;
  const [sent]=outgoing,body=sent.texts[0];
  const clock=future?rowClock(view,sent):null;
  if(aligned(body.boundsInScreen,view.screen)!=='outgoing'||body.text!==original||
     body.className!=='android.widget.TextView'||body.children?.length||body.contentDescription||
     sent.node.text||(sent.node.contentDescription&&sent.node.contentDescription!==body.text)||
     descendants(sent.node).some(n=>n!==body&&n!==clock&&n!==sent.node&&(n.text||n.contentDescription)))return null;
  return sent;
}

function oaList(node,parents){
  for(let p=parents.get(node);p;p=parents.get(p)){
    if(p.isScrollable===true||resource(p,'chat_ui_message_list'))return p;
  }
  return parents.get(node);
}

function oaEvidence(view,parents,code,original,citation,quoteOnly=false,futureMain=null,fullCitation=false){
  const {row,quote,anchor,reply}=citation??{};
  const sent=quoteOnly?null:oaOriginal(view,code,original,Boolean(futureMain));
  if(!completeOaText(original)||(!quoteOnly&&!sent))return null;
  if(row&&(quote.children?.length!==1||quote.children[0]!==anchor||
     !['android.widget.LinearLayout','android.widget.TextView'].includes(quote.className)||
     [anchor,reply].some(n=>n.className!=='android.widget.TextView'||n.children?.length)))return null;
  const headers=view.nodes.filter(n=>resource(n,'header_title'));
  const first=sent??row;
  if(!first||headers.length!==1||headers[0].boundsInScreen.bottom>first.bounds.top)return null;
  const list=oaList(first.node,parents);
  if(!list||
     (sent&&row&&(sent.bounds.bottom>row.bounds.top||list!==oaList(row.node,parents))))return null;
  const futureHeader=futureMain?bounded(futureMain,view.screen):null;
  if(futureMain&&(!futureHeader||futureHeader.bottom>first.bounds.top||
     !resource(list,'chat_ui_message_list')||list.isScrollable!==true||!descendants(futureMain)?.includes(headers[0])))return null;
  const headerNodes=futureMain?new Set(descendants(futureMain)??[]):null;

  // Even clipped or hidden duplicates make the original ambiguous. On the
  // pre-jump page this also excludes a matching outgoing body anywhere.
  const body=sent?.texts[0],evidence=new Set([sent?.node,body,quote,anchor,reply]);
  if(view.nodes.some(n=>(!futureMain||view.dialogue.has(n))&&!evidence.has(n)&&[n.text,n.contentDescription].some(t=>
    typeof t==='string'&&t.includes(code))))return null;
  const path=new Set(),location=[view.screen.width,view.screen.height];
  if(futureMain)for(const item of [sent,row]){
    const clock=item&&rowClock(view,item);
    if(clock)path.add(clock);
  }
  let frame;
  for(const leaf of [headers[0],list,body,anchor,reply]){
    if(!leaf)continue;
    let child=leaf.boundsInScreen;
    for(let n=leaf;n;n=parents.get(n)){
      // AndroidState may have a synthetic root containing only children.
      if(!parents.has(n)&&Object.keys(n).length===1&&Array.isArray(n.children))break;
      const b=bounded(n,view.screen);
      if(n.packageName!==LINE||n.isEditable||!b||!withinViewport(view,n,b)||!contained(child,b))return null;
      if(n!==headers[0]&&n!==futureMain&&!evidence.has(n)&&(!futureMain||view.dialogue.has(n))&&(n.text||n.contentDescription))return null;
      child=b;
      path.add(n);
      location.push(n.resourceId,n.className,n.isScrollable,b.left,b.top,b.right,b.bottom);
    }
    // Header and native viewport must stay put across navigation. Message
    // rows may move only between the two independently stable pages.
    if(leaf===list)frame=JSON.stringify(location);
  }
  for(const n of view.nodes){
    if(path.has(n)||!parents.has(n)||!potentiallyVisible(view,n))continue;
    const b=n.boundsInScreen;
    if(headerNodes?.has(n)&&n.packageName===LINE&&b&&contained(b,futureHeader))continue;
    if(!b||![b.left,b.top,b.right,b.bottom].every(Number.isSafeInteger)||!validArea(b)||
      intersects(b,headers[0].boundsInScreen)||(sent&&intersects(b,sent.bounds))||(row&&intersects(b,row.bounds)))return null;
  }
  location.push(Boolean(sent?.node.contentDescription));
  const result={frame,location:JSON.stringify(location)};
  if(quoteOnly&&!fullCitation){
    if(quote.isClickable!==true)return null;
    const q=quote.boundsInScreen,c=anchor.boundsInScreen;
    const x=Math.round((q.left+q.right)/2),y=Math.round((q.top+q.bottom)/2);
    if(x<=c.left||x>=c.right||y<=c.top||y>=c.bottom)return null;
    result.point={x,y};
  }
  return result;
}

// For a future original send, compare the actual native outgoing body in
// two independent authenticated reads before source binding. This does not
// identify the account or authorize any write: the worker must separately
// establish the same native account and current original-submission lease.
export async function nativeSentOriginalDigest(first,second,chat,reference){
  if(first===second||!validRelayDestination(chat))return null;
  const heading=relayHeading({eventKind:'created',replyReference:reference});
  if(!heading)return null;
  const code=heading.slice('預約識別碼：'.length,-2),seen=new WeakSet();
  const read=state=>{
    const view=readScreen(state,chat);if(!view)return null;
    const parents=pairParents(state,view,seen);if(!parents)return null;
    const rows=originals(view,code);if(rows.length!==1)return null;
    const original=rows[0].texts[0].text;
    if(!original?.startsWith(heading))return null;
    const evidence=oaEvidence(view,parents,code,original,null);
    return evidence?{original,location:evidence.location}:null;
  };
  const a=read(first),b=read(second);
  if(!a||!b||a.original!==b.original||a.location!==b.location)return null;
  return {reference,messageSha256:await relayTextSha256(a.original)};
}

// The ordinary OA chat exposes a real native menu, title, status and list.
// Keep the old trial parser untouched; separately validate this known native
// layout for future original receipts under approved account navigation.
// A configured chat is authorized by the existing recipient route. Native
// observation needs the real chat header/title and message hierarchy, not an
// OA kind, public account identifier, profile menu or additional approval.
export function nativeConfiguredChatHeader(state,chat){
  if(!validRelayDestination(chat)||state?.truncated===true||state?.byteTruncated===true||state?.deadTree===true)return null;
  const view=readScreen(state,chat);if(!view)return null;
  const titles=view.nodes.filter(n=>resource(n,'header_title'));
  const mains=view.nodes.filter(n=>resource(n,'chat_ui_main_header')&&bounded(n,view.screen));
  if(titles.length!==1||mains.length!==1)return null;
  const title=titles[0],main=mains[0],bounds=bounded(main,view.screen),tb=bounded(title,view.screen);
  return bounds&&tb&&title.className==='android.widget.TextView'&&contained(tb,bounds)&&
    withinViewport(view,main,bounds)&&bounds.bottom<=view.screen.height*.25&&descendants(main)?.includes(title)?main:null;
}
// Independently observed native relationship for supported chat layouts.
// The raw marker is transient and must not be sent to the model or logged.
// A marker is evidence of continuity only, never a recipient grant.
// Unknown layouts fail closed; no new user enrollment.
export function nativeConversationIdentity(state,chat){
  if(!validRelayDestination(chat)||state?.truncated===true||state?.byteTruncated===true||state?.deadTree===true)return null;
  const view=readScreen(state,chat);
  return view?headerAccount(view,chat):null;
}
function headerAccount(view,chat){
  const titles=view.nodes.filter(n=>resource(n,'header_title'));
  const identifiers=view.nodes.filter(n=>resource(n,'header_oa_chat_status_bar'));
  // A duplicate or hidden native identifier is not a unique observation.
  if(titles.length!==1||identifiers.length!==1)return null;
  const [title]=titles,[identifier]=identifiers;
  const tb=bounded(title,view.screen),ib=bounded(identifier,view.screen);
  if(!tb||!ib||!withinViewport(view,title,tb)||!withinViewport(view,identifier,ib)||
    title.className!=='android.widget.TextView'||identifier.className!=='android.widget.TextView'||
    title.text!==chat||typeof identifier.text!=='string'||!/^@[a-z0-9._-]{3,32}$/.test(identifier.text)||
    tb.bottom>ib.top||Math.max(tb.left,ib.left)>=Math.min(tb.right,ib.right)||ib.bottom>view.screen.height*0.25)return null;
  // Both fields must occur in the same visible, native header container.
  // An id-shaped string elsewhere, even in a LINE TextView, cannot qualify.
  const common=view.nodes.filter(n=>resource(n,'header_root')&&bounded(n,view.screen)).filter(n=>{
    const bounds=bounded(n,view.screen),children=descendants(n);
    return bounds&&withinViewport(view,n,bounds)&&contained(tb,bounds)&&contained(ib,bounds)&&
      children?.includes(title)&&children.includes(identifier);
  });
  return common.length===1?identifier.text:null;
}

// The normal OA chat and details header use different native controls.
// Only locate a fixed, observed navigation control; callers must establish
// a current authorized route and independently read identity after opening.
export function nativeConversationNavTarget(state,chat,action,expectedAccount=null,onInvalid=undefined){
  const reject=reason=>{onInvalid?.(reason);return null;};
  if(!validRelayDestination(chat)||state?.truncated===true||state?.byteTruncated===true||state?.deadTree===true)return reject('invalid_scope_or_tree');
  const view=readScreen(state,chat,onInvalid);if(!view)return null;
  const opening=action==='open';
  if(!opening&&action!=='close')return reject('invalid_navigation_action');
  const titles=view.nodes.filter(n=>resource(n,'header_title'));
  const statuses=view.nodes.filter(n=>resource(n,'header_oa_chat_status_bar'));
  if(titles.length!==1||statuses.length!==1)return reject('native_header_layout_unavailable');
  const title=titles[0],status=statuses[0];
  // Identify the supported native controls structurally. Never read
  // service captions as dialogue, identity or permission to proceed.
  if(!opening&&(!expectedAccount||headerAccount(view,chat)!==expectedAccount))return reject('native_identity_mismatch');
  const id=opening?'header_button_layout':'header_up_button_bg';
  const label=opening?'Menu 按鍵':'返回';
  const cls=opening?'android.widget.FrameLayout':'android.widget.LinearLayout';
  const controls=view.nodes.filter(n=>resource(n,id)&&n.contentDescription===label);
  if(controls.length!==1)return reject('native_control_missing_or_ambiguous');
  const c=controls[0],cb=bounded(c,view.screen),tb=bounded(title,view.screen),sb=bounded(status,view.screen);
  if(!cb||!tb||!sb||c.className!==cls||c.isClickable!==true||
    !withinViewport(view,c,cb)||!withinViewport(view,status,sb)||cb.bottom>view.screen.height*.25||
    (opening?cb.left<view.screen.width*.75:cb.right>view.screen.width*.25))return reject('native_control_geometry_invalid');
  const headers=view.nodes.filter(n=>resource(n,'header_root')&&bounded(n,view.screen)).filter(n=>{
    const b=bounded(n,view.screen),children=descendants(n);
    return b&&withinViewport(view,n,b)&&[cb,tb,sb].every(x=>contained(x,b))&&
      [c,title,status].every(x=>children?.includes(x));
  });
  if(headers.length!==1)return reject('native_header_container_invalid');
  const mains=view.nodes.filter(n=>resource(n,'chat_ui_main_header')&&bounded(n,view.screen));
  if(opening?(mains.length!==1||!descendants(mains[0])?.includes(headers[0])):mains.length!==0)return reject('native_main_header_invalid');
  return {x:Math.round((cb.left+cb.right)/2),y:Math.round((cb.top+cb.bottom)/2)};
}

export async function nativeFutureSentOriginalDigest(first,second,chat,reference){
  if(first===second||!validRelayDestination(chat))return null;
  const heading=relayHeading({eventKind:'created',replyReference:reference});if(!heading)return null;
  const code=heading.slice('預約識別碼：'.length,-2),seen=new WeakSet();
  const read=state=>{
    if(!nativeConfiguredChatHeader(state,chat))return null;
    const view=readScreen(state,chat);if(!view)return null;
    const parents=pairParents(state,view,seen,true);if(!parents)return null;
    const rows=originals(view,code);if(rows.length!==1)return null;
    const original=rows[0].texts[0].text;
    if(!original?.startsWith(heading)||!completeOaText(original))return null;
    const sent=oaOriginal(view,code,original,true);if(!sent)return null;
    const body=sent.texts[0],list=oaList(sent.node,parents);
    if(!resource(list,'chat_ui_message_list')||!bounded(list,view.screen)||list.isScrollable!==true)return null;
    const main=view.nodes.find(n=>resource(n,'chat_ui_main_header'));
    if(!main||!bounded(main,view.screen)||main.boundsInScreen.bottom>sent.bounds.top)return null;
    const path=new Set(),location=[view.screen.width,view.screen.height,main.boundsInScreen];
    const clock=rowClock(view,sent);
    if(clock)path.add(clock);
    let child=body.boundsInScreen,hasList=false;
    for(let n=body;n;n=parents.get(n)){
      if(!parents.has(n)&&Object.keys(n).length===1&&Array.isArray(n.children))break;
      const b=bounded(n,view.screen);
      if(n.packageName!==LINE||n.isEditable||!b||!withinViewport(view,n,b)||!contained(child,b)||
        (view.dialogue.has(n)&&n!==body&&n!==sent.node&&(n.contentDescription||n.text)))return null;
      if(n===list)hasList=true;
      path.add(n);location.push([n.resourceId,n.className,b]);child=b;
    }
    if(!hasList||view.nodes.some(n=>view.dialogue.has(n)&&n!==body&&n!==sent.node&&[n.text,n.contentDescription].some(t=>typeof t==='string'&&t.includes(code))))return null;
    if(view.nodes.some(n=>!path.has(n)&&potentiallyVisible(view,n)&&n.boundsInScreen&&intersects(n.boundsInScreen,sent.bounds)))return null;
    return {original,location:JSON.stringify(location)};
  };
  const a=read(first),b=read(second);
  return a&&b&&a.original===b.original&&a.location===b.location
    ?{reference,messageSha256:await relayTextSha256(a.original)}:null;
}

// Configured native chat header layout, using the exact observed model-approved
// reply text. Semantics are not inferred in these source evidence functions.
const futureReplyChecks=(replyText,extra={})=>({seen:new WeakSet(),future:true,acceptReply:(_reference,text)=>text===replyText,...extra});
const validFutureReply=text=>typeof text==='string'&&Boolean(text.trim())&&text.length<=300&&text.isWellFormed()&&!/[\p{Cc}\p{Cf}]/u.test(text);
export async function nativeFutureReplyPairDigest(first,second,chat,reference,replyText){
  if(first===second||!validFutureReply(replyText))return null;
  const rows=stableOaRows(first,second,chat,[reference],futureReplyChecks(replyText));
  return rows.length===1?(await digestRows(rows))[0]:null;
}
// The native LINE citation contains the complete submitted body in its
// child even when its accessibility label ends in an ellipsis. Accept only
// the dedicated native sender description and exact repeated child. Never
// return the quote text or a tap target. The caller still needs the live
// original task or sealed source, conversation and DB fingerprint.
export async function nativeFullCitationDigest(first,second,chat,reference,replyText){
  if(first===second||!validFutureReply(replyText))return null;
  const rows=stableOaRows(first,second,chat,[reference],futureReplyChecks(replyText,{quoteOnly:true,fullCitation:true}));
  return rows.length===1?(await digestRows(rows))[0]:null;
}
export async function nativeFutureReplyJumpTarget(first,second,chat,reference,replyText){
  if(first===second||!validFutureReply(replyText))return null;
  const target=stableOaRows(first,second,chat,[reference],futureReplyChecks(replyText,{quoteOnly:true}));
  if(target.length!==1||!target[0].point)return null;
  return {point:target[0].point,reference,messageSha256:await relayTextSha256(target[0].original)};
}
export async function nativeFutureReplyJumpDigest(first,second,after1,after2,chat,reference,replyText){
  if(first===second||after1===after2||!validFutureReply(replyText))return null;
  const checks=futureReplyChecks(replyText,{quoteOnly:true});
  const candidates=stableOaRows(first,second,chat,[reference],checks);
  if(candidates.length!==1)return null;
  const target=candidates[0];
  const landed=stableOaRows(after1,after2,chat,[reference],futureReplyChecks(replyText,{seen:checks.seen,target}));
  const rows=landed.filter(r=>r.frame===target.frame&&r.original===target.original&&
    (r.reply===undefined||(r.reply===target.reply&&r.clipped===target.clipped)));
  return rows.length===1?(await digestRows(rows))[0]:null;
}

function readQuoteRows(state,chat,sources,observe,pairReads){
  if(!validRelayDestination(chat)||!Array.isArray(sources)||!sources.length||sources.length>20)return [];
  const view=readScreen(state,chat);
  if(!view)return [];
  const parents=pairReads&&pairParents(state,view,pairReads.seen,pairReads.future===true);
  if(pairReads&&!parents)return [];
  const futureMain=pairReads?.future?nativeConfiguredChatHeader(state,chat):null;
  if(pairReads?.future&&!futureMain)return [];
  const possible=view.nodes.filter(n=>potentiallyVisible(view,n));
  if(possible.filter(n=>resource(n,'header_title')).length!==1)return [];
  const quotes=possible.filter(n=>resource(n,'chat_ui_replied_original'));
  const quoteParts=new Map(quotes.map(node=>[node,descendants(node)]));
  // A second copy of the only full text invalidates an OA preview even
  // when the duplicate is detached from a visible quote or clipped out.
  const contents=view.nodes.filter(n=>resource(n,'chat_ui_content_text'));
  const bodies=possible.filter(n=>resource(n,'chat_ui_message_text'));
  const rows=possible.filter(n=>resource(n,'chat_ui_row_text_message'));
  const inside=(node,parent)=>{
    const bounds=bounded(node,view.screen);
    return bounds&&contained(bounds,parent)&&withinViewport(view,node,bounds);
  };
  const obstacles=[...rows,...quotes,...bodies];
  const byHeading=new Map();
  for(const source of sources){
    const {reference,original}=source??{};
    const heading=relayHeading({eventKind:'created',replyReference:reference});
    if(!heading)return [];
    const code=heading.slice('預約識別碼：'.length,-2);
    // A duplicate or malformed source must not make another one appear unique.
    if(byHeading.has(code))byHeading.set(code,null);
    else byHeading.set(code,{reference,original,heading});
  }
  const matches=[];
  for(const [code,source] of byHeading){
    if(!source)continue;
    const {heading,reference}=source;
    // Count ambiguous, clipped and contradictory observations before
    // evaluating reply wording. An adjacent ordinary message cannot qualify.
    const cites=text=>typeof text==='string'&&text.includes(code);
    const hits=quotes.filter(q=>quoteParts.get(q)?.some(n=>cites(n.text)||cites(n.contentDescription)));
    const described=bodies.filter(n=>cites(n.contentDescription));
    if(pairReads?.target&&!hits.length&&!described.length){
      // The quote has left the viewport. A hidden or detached copy still
      // disqualifies this landing in oaEvidence's duplicate check.
      const {original}=pairReads.target;
      const proof=oaEvidence(view,parents,code,original,null,false,futureMain);
      if(proof)matches.push({reference,original,...proof});
      continue;
    }
    if(hits.length!==1||described.length!==1)continue;
    const quote=hits[0],reply=described[0];
    const owners=view.rows.filter(row=>row.quotes.includes(quote)||row.texts.includes(reply));
    if(owners.length!==1)continue;
    const [row]=owners;
    if(row.direction!=='incoming'||row.quotes.length!==1||row.quotes[0]!==quote||
      row.texts.length!==1||row.texts[0]!==reply||!withinViewport(view,row.node,row.bounds)||
      !inside(quote,row.bounds)||!inside(reply,row.bounds)||quote.boundsInScreen.bottom>reply.boundsInScreen.top)continue;
    if(aligned(quote.boundsInScreen,view.screen)!=='incoming'||
       aligned(reply.boundsInScreen,view.screen)!=='incoming'||
       !(pairReads?.acceptReply?pairReads.acceptReply(reference,reply.text):
         parents?isOaConfirmation(reply.text):['確認預約','預約成功'].includes(reply.text)))continue;
    // Accept only a single complete dedicated source. No inferred prefix,
    // substring classification, extra forwarding label or other visible text.
    const content=quoteParts.get(quote).filter(n=>resource(n,'chat_ui_content_text'));
    if(content.length>1)continue;
    const anchor=content[0]??quote;
    if(observe&&!content.length)continue;
    let original=observe?anchor.text:source.original;
    // A clipped child cannot stand in for a full message. For the paired
    // flow only, require the independently rendered outgoing original on
    // BOTH reads. The exact full heading, preview prefix, sender label,
    // geometry and backend submission fingerprint must all agree.
    const partial=futureMain&&!pairReads.quoteOnly&&typeof anchor.text==='string'&&
      anchor.text.startsWith(heading)&&anchor.text.endsWith('…');
    if(partial){
      const sent=originals(view,code);
      if(sent.length!==1)continue;
      original=sent[0].texts[0].text;
      if(!original.startsWith(anchor.text.slice(0,-1))||!oaQuotePreview(quote,reply,anchor,original,true))continue;
    }
    if(!exactLine(original,code)||!original.isWellFormed()||!original.startsWith(heading+'預約日期：')||
       (!partial&&anchor.text!==original)||!inside(anchor,quote.boundsInScreen))continue;
    const clipped=reply.contentDescription!==original;
    if(pairReads?.fullCitation&&!clipped)continue;
    if(clipped&&(!oaQuotePreview(quote,reply,anchor,original,Boolean(futureMain))||
      contents.some(n=>n!==anchor&&(cites(n.text)||cites(n.contentDescription)))))continue;
    const clock=futureMain?rowClock(view,row):null;
    if(descendants(row.node).some(n=>(n!==clock&&n!==anchor&&n!==reply&&n.text)||
      (n!==reply&&!(clipped&&n===quote)&&n.contentDescription)))continue;
    // An obscured unrelated quote with known, disjoint bounds does not
    // invalidate every other row. Unknown geometry is never proof of separation.
    if(obstacles.some(n=>{
      if(n===row.node||n===quote||n===reply)return false;
      const b=n.boundsInScreen;
      return !b||![b.left,b.top,b.right,b.bottom].every(Number.isSafeInteger)||
        !validArea(b)||intersects(b,row.bounds);
    }))continue;
    if(parents){
      const proof=oaEvidence(view,parents,code,original,{row,quote,anchor,reply},pairReads.quoteOnly,futureMain,pairReads.fullCitation);
      if(proof)matches.push({reference,original,reply:reply.text,clipped,preview:partial?anchor.text:null,...proof});
    }else matches.push({reference,original});
  }
  return matches;
}

// #513: read-only semantic candidate input. The preview is not authoritative
// proof of which original was sent, nor a receipt, lease or authorization.
// Never use these results to change a booking; a separately authorized
// backend must establish the original source and current state independently.
const llmNativeDescriptionPrefix='回覆預約通知用的訊息。預約通知用的原始訊息：';
// Traverse the native text rows from the bottom, in windows of 20. Never
// infer a relationship from ordinal position. Duplicate checks below use
// the entire observation, including rows outside the current window.
function* quotedWindows(view,byCode){
  const ordered=view.rows.slice().sort((a,b)=>b.bounds.bottom-a.bounds.bottom);
  for(let start=0;start<ordered.length;start+=20){
    for(const row of ordered.slice(start,start+20)){
      if(row.direction!=='incoming'||row.quotes.length!==1||row.texts.length!==1)continue;
      const [quote]=row.quotes,[reply]=row.texts;
      const label=reply.contentDescription;
      if(typeof label!=='string')continue;
      const text=label.startsWith(llmNativeDescriptionPrefix)?label.slice(llmNativeDescriptionPrefix.length):label;
      const code=/^預約識別碼：([0-9a-f]{10})\n\n/u.exec(text)?.[1];
      if(code&&byCode.has(code))yield {row,quote,reply,code,...byCode.get(code)};
    }
  }
}
export function nativeLlmReplyCandidates(state,chat,references){
  if(!nativeChatInputIdle(state)||!validRelayDestination(chat)||!Array.isArray(references)||!references.length||references.length>20||
    new Set(references).size!==references.length)return [];
  const headings=references.map(reference=>({reference,heading:relayHeading({eventKind:'created',replyReference:reference})}));
  if(headings.some(x=>!x.heading)||new Set(headings.map(x=>x.heading)).size!==headings.length)return [];
  const view=readScreen(state,chat);
  if(!view)return [];
  const visible=view.nodes.filter(n=>potentiallyVisible(view,n));
  const quotes=visible.filter(n=>resource(n,'chat_ui_replied_original'));
  const texts=visible.filter(n=>resource(n,'chat_ui_message_text'));
  const byCode=new Map(headings.map(scope=>[scope.heading.slice('預約識別碼：'.length,-2),scope]));
  const result=new Map();
  for(const {row,quote,reply,code,reference,heading} of quotedWindows(view,byCode)){
    const mentions=n=>[n.text,n.contentDescription].some(t=>typeof t==='string'&&t.includes(code));
    const hits=quotes.filter(q=>descendants(q)?.some(mentions));
    const paired=texts.filter(n=>typeof n.contentDescription==='string'&&n.contentDescription.includes(code));
    if(hits.length!==1||paired.length!==1||hits[0]!==quote||paired[0]!==reply||
      view.rows.some(r=>r!==row&&(r.quotes.includes(quote)||r.texts.includes(reply)))||
      !withinViewport(view,row.node,row.bounds))continue;
    const qb=bounded(quote,view.screen),rb=bounded(reply,view.screen);
    if(!qb||!rb||!contained(qb,row.bounds)||!contained(rb,row.bounds)||!withinViewport(view,quote,qb)||
      !withinViewport(view,reply,rb)||qb.bottom>rb.top||aligned(qb,view.screen)!=='incoming'||aligned(rb,view.screen)!=='incoming')continue;
    const contents=descendants(quote)?.filter(n=>resource(n,'chat_ui_content_text'))??[];
    if(contents.length>1||contents.some(n=>typeof n.text!=='string'||!n.text.startsWith(heading)||n.text.includes('-----取消預約-----')))continue;
    // Both the provider's clipped preview and an ordinary complete native
    // quoted message can identify the observed 10-code. Do not require OA
    // account UI or interpret arbitrary unquoted text as a source.
    const preview=typeof quote.contentDescription==='string'&&quote.contentDescription===reply.contentDescription&&
      quote.contentDescription.startsWith(llmNativeDescriptionPrefix+heading)&&!quote.contentDescription.includes('-----取消預約-----');
    const ordinary=contents.length===1&&exactLine(contents[0].text,code)&&reply.contentDescription===contents[0].text&&
      (!quote.contentDescription||quote.contentDescription===reply.contentDescription);
    if(!preview&&!ordinary)continue;
    if(typeof reply.text!=='string'||!reply.text.trim()||reply.text.length>300||!reply.text.isWellFormed()||
       /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(reply.text))continue;
    // Deliberately do not classify by fixed success wording; preserve only
    // the actual reply for a later expressly authorized semantic model call.
    result.set(reference,{reference,replyText:reply.text,source:'native_quote_preview'});
  }
  // Keep the adapter contract in caller scope order for batch inference.
  return references.flatMap(ref=>result.has(ref)?[result.get(ref)]:[]);
}

// Closed diagnostics only. No raw state, sender, identifier, text, digest,
// coordinates or counts. Never use a failure classification as proof.
export function nativeSourceFailure(first,second,chat,reference){
  const heading=relayHeading({eventKind:'created',replyReference:reference});
  if(!heading)return 'invalid_reference';
  const code=heading.slice('預約識別碼：'.length,-2),seen=new WeakSet();
  for(const state of [first,second]){
    const view=readScreen(state,chat);
    if(!view||!nativeConfiguredChatHeader(state,chat))return 'invalid_chat_view';
    if(!pairParents(state,view,seen,true))return 'incomplete_or_unsafe_tree';
    if(!view.nativeRows)return 'no_native_rows';
    const sent=visibleReferenceBodies(view,code),quotes=relevantQuotes(view,code);
    if(sent.length>1||quotes.length>1)return 'duplicate_source';
    if(!sent.length&&!quotes.length)return 'reference_out_of_view';
    if(!view.nodes.some(n=>resource(n,'chat_ui_message_list')&&n.isScrollable===true))return 'list_layout_unavailable';
    if(sent.length&&!originals(view,code).length)return 'outgoing_geometry_invalid';
    if(sent.length&&!oaOriginal(view,code,sent[0].text,true))return 'outgoing_layout_unavailable';
    if(quotes.length&&!nativeLlmReplyCandidates(state,chat,[reference]).length)return 'quote_layout_unavailable';
    if(quotes.length&&!descendants(quotes[0])?.some(n=>resource(n,'chat_ui_content_text')&&exactLine(n.text,code)&&completeOaText(n.text)))
      return 'quote_body_incomplete';
  }
  return 'source_geometry_or_continuity';
}
