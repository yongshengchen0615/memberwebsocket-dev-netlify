// The complete created-event UUID stays on the server-owned booking. The
// first ten characters are for reading only, never for matching a receipt.
export function relayHeading(booking) {
  const header=booking?.eventKind==='cancelled'?'-----取消預約-----\n':'';
  const reference=booking?.replyReference;
  if(reference==null)return header;
  if(typeof reference!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(reference))return null;
  // A cancellation retains the original binding on the server only.
  return header||'預約識別碼：'+reference.replaceAll('-','').slice(0,10)+'\n\n';
}

// Compare the exact UTF-8 bytes. Never trim, reformat or normalize the text.
export async function relayTextSha256(text) {
  if(typeof text!=='string'||!text.isWellFormed())throw Error('RELAY_INVALID_TEXT');
  const bytes=new TextEncoder().encode(text);
  try{
    const hash=await crypto.subtle.digest('SHA-256',bytes);
    return Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('');
  }finally{bytes.fill(0);}
}
