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
  const rows=[];
  for(const node of nodes.filter(n=>resource(n,'chat_ui_row_text_message'))){
    const bounds=bounded(node,screen);if(!bounds)continue;
    const children=descendants(node);if(!children)return null;
    const quotes=children.filter(n=>resource(n,'chat_ui_replied_original'));
    const texts=children.filter(n=>resource(n,'chat_ui_message_text'));
    const center=(bounds.left+bounds.right)/2/screen.width;
    const direction=center<0.48&&bounds.left<screen.width*0.25?'incoming':center>0.52&&bounds.right>screen.width*0.75?'outgoing':null;
    if(!direction)continue;
    rows.push({bounds,direction,quotes,texts});
  }
  return {screen,rows};
}
function originals(view,ref){return view.rows.filter(row=>row.direction==='outgoing'&&!row.quotes.length&&row.texts.length===1&&
  bounded(row.texts[0],view.screen)&&contained(row.texts[0].boundsInScreen,row.bounds)&&exactLine(row.texts[0].text,ref));}
function quoteTarget(view,ref,checkText){
  if(!view||originals(view,ref).length)return null;
  const matches=[];
  for(const row of view.rows){
    if(row.direction!=='incoming'||row.quotes.length!==1||row.texts.length!==1)continue;
    const quote=row.quotes[0],reply=row.texts[0];
    const qb=bounded(quote,view.screen),rb=bounded(reply,view.screen);
    if(!qb||!rb||!contained(qb,row.bounds)||!contained(rb,row.bounds)||!checkText(reply.text)||qb.bottom>rb.top)continue;
    const contents=descendants(quote)?.filter(n=>resource(n,'chat_ui_content_text'))??[];
    if(contents.length!==1||!exactLine(contents[0].text,ref))continue;
    matches.push({point:{x:Math.round((qb.left+qb.right)/2),y:Math.round((qb.top+qb.bottom)/2)},original:contents[0].text});
  }
  return matches.length===1?matches[0]:null;
}
export function nativeQuoteTarget(state,chat,ref,replyText){
  return quoteTarget(readScreen(state,chat),ref,text=>text===replyText);
}

// Strictly private diagnostic: unique incoming native quote of the exact
// authorized reference, independent of a generated model text. The original
// body is used only in memory for the after-jump comparison.
export function nativeDiagnosticTarget(state,chat,ref){
  const view=readScreen(state,chat);
  return {rawStructureOk:Boolean(view),target:quoteTarget(view,ref,text=>typeof text==='string'&&text.trim().length>0&&text.length<=300&&!/[\u0000-\u001f\u007f]/.test(text))};
}
export function nativeQuoteOriginal(state,chat,ref,target){
  const view=readScreen(state,chat);if(!view||!target)return false;
  const matches=originals(view,ref);
  return matches.length===1&&matches[0].texts[0].text===target.original;
}

// A same-room queue exception must use a freshly read native header, not a model echo.
export const nativeRoomMatches=(state,chat)=>readScreen(state,chat)!==null;
