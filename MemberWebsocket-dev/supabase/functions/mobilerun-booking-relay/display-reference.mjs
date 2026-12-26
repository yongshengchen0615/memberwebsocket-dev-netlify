// The complete created-event UUID stays on the server-owned booking. The
// first ten characters are for reading only, never for matching a receipt.
export function relayHeading(booking) {
  const header=booking?.eventKind==='cancelled'?'-----取消預約-----\n':'';
  const reference=booking?.replyReference;
  if(reference==null)return header;
  if(typeof reference!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(reference))return null;
  return header+'預約識別碼：'+reference.replaceAll('-','').slice(0,10)+'\n\n';
}

// Same exact UTF-8 representation at the #895 submission boundary and both
// #952 observations. No trimming, newline rewriting or Unicode normalization.
export async function relayTextSha256(text) {
  const bytes=new TextEncoder().encode(text);
  try{
    const hash=await crypto.subtle.digest('SHA-256',bytes);
    return Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('');
  }finally{bytes.fill(0);}
}
