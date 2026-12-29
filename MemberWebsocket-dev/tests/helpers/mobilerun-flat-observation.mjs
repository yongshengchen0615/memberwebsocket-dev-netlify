import {relayHeading} from '../../supabase/functions/mobilerun-booking-relay/display-reference.mjs';

// Aggregate-only diagnostic for an already captured, normalized flat page.
// LINE's missing room, sender, original message and parent IDs cannot be
// recovered from text, screen coordinates, row order or booking data.
// Do not expose matched identifiers, a decision per booking or a receipt.
const prefix='回覆預約通知用的訊息。預約通知用的原始訊息：';
const empty=value=>value==null||value==='';
const cites=(value,code)=>typeof value==='string'&&value.includes('預約識別碼：'+code);
const clean=value=>typeof value==='string'&&value.length<=4200&&!/[\u0000-\u0009\u000b-\u001f\u007f\u200b\u202a-\u202e\u2066-\u2069]/u.test(value);
function completeText(t,heading){
  return clean(t)&&t.startsWith(heading)&&!t.includes('…')&&!t.includes('...')&&
    t.split('預約識別碼').length===2&&!t.includes('-----取消預約-----')&&
    /^預約日期：\d{4}-\d\d-\d\d\n預約時間：\d\d:\d\d\n[\s\S]+\n預約項目：[^\n]+\n預約技師：[^\n]+$/u.test(t.slice(heading.length));
}

export function countFlatQuoteText(page,references){
  const counts={textMatches:0,literalReplies:0};
  const nodes=page?.nodes;
  if(!Array.isArray(nodes)||!nodes.length||nodes.length>4000||
     page.offset!==0||page.truncated!==false||page.hasMore!==false||
     page.nodeCount!==nodes.length||page.total!==nodes.length||
     !Array.isArray(references)||!references.length||references.length>20)return counts;
  const headings=new Map();
  for(const reference of references){
    const heading=relayHeading({eventKind:'created',replyReference:reference});
    if(!heading)return counts;
    const code=heading.slice('預約識別碼：'.length,-2);
    headings.set(code,headings.has(code)?null:heading);
  }
  const quotes=nodes.filter(n=>n?.resourceId==='chat_ui_replied_original');
  const replies=nodes.filter(n=>n?.resourceId==='chat_ui_message_text');
  const contents=nodes.filter(n=>n?.resourceId==='chat_ui_content_text');
  for(const [code,heading] of headings){
    if(!heading)continue;
    const q=quotes.filter(n=>cites(n.d,code));
    const r=replies.filter(n=>cites(n.d,code));
    const c=contents.filter(n=>cites(n.t,code));
    if(q.length!==1||r.length!==1||c.length!==1)continue;
    const [quote]=q,[body]=r,[content]=c;
    if(quote.className!=='LinearLayout'||!empty(quote.t)||body.className!=='TextView'||
       content.className!=='TextView'||!empty(content.d)||!clean(body.t)||!body.t.trim()||
       body.t.length>300||body.d!==quote.d||!completeText(content.t,heading))continue;
    // Strictly the observed synthetic 120-character preview contract.
    // A truncated description without independent complete content is useless.
    const description=Array.from(prefix+content.t);
    if(description.length<=120||quote.d!==description.slice(0,119).join('')+'…')continue;
    counts.textMatches++;
    if(body.t==='確認預約'||body.t==='預約成功')counts.literalReplies++;
  }
  return counts;
}
