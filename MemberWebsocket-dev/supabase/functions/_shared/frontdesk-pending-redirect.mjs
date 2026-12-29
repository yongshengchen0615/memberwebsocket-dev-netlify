// The server never fetches this destination. It projects the merchant's stored
// URL only to its verified pending applicant, after LINE identity and OA proof.
export function normalizePendingRedirectUrl(value,liffId){
 if(typeof value!=='string'||value.length>2048||/[\p{Cc}\p{Cf}\\]/u.test(value))return null;
 const input=value.trim();
 if(!input)return '';
 if(!/^https:\/\/[^@/?#]+(?:[/?#]|$)/i.test(input)||/\s/u.test(input))return null;
 try{
  const url=new URL(input),host=url.hostname.replace(/\.$/,'');
  const path=decodeURIComponent(url.pathname);
  if(url.protocol!=='https:'||url.username||url.password||url.port||
     !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/i.test(host)||
     /\.(?:localhost|local|internal|lan|home)$/i.test(host)||
     /^\/frontdesk(?:-shared)?(?:\/|$)/i.test(path)||
     (liffId&&(host==='liff.line.me'||host==='line.me')&&path.split('/').includes(liffId))||
     url.href.length>2048)return null;
  url.hostname=host;
  return url.href;
 }catch{return null;}
}
