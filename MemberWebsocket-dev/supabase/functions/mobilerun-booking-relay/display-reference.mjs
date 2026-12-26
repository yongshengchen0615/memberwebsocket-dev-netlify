// The complete created-event UUID stays on the server-owned booking. The
// first ten characters are for reading only, never for matching a receipt.
export function relayHeading(booking) {
  const header=booking?.eventKind==='cancelled'?'-----取消預約-----\n':'';
  const reference=booking?.replyReference;
  if(reference==null)return header;
  if(typeof reference!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(reference))return null;
  return header+'預約識別碼：'+reference.replaceAll('-','').slice(0,10)+'\n\n';
}
