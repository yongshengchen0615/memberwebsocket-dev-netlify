const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.resolve(__dirname,'..');
const read=name=>fs.readFileSync(path.join(root,name),'utf8');
// Inventory of all served HTML entrypoints. This is a static completeness
// guard only; dynamic operations and every device still require their own tests.
const entries=[
  'admin/frontdesk-settings/index.html','admin/index.html','admin/merchant-admin-request.html',
  'admin/merchant-notification-self.html','admin/notification-recipient-link.html','admin/workspace.html',
  'booking/admin/index.html','booking/index.html','calendar/index.html','event/index.html',
  'frontdesk-shared/index.html','frontdesk/index.html','index.html','member/index.html',
  'platform/index.html','points/index.html','technician/index.html',
];
function discover(directory=''){
  const found=[];
  for(const entry of fs.readdirSync(path.join(root,directory),{withFileTypes:true})){
    const relative=path.posix.join(directory,entry.name);
    if(entry.isDirectory() && !['tests','node_modules','supabase','docs'].includes(entry.name)) found.push(...discover(relative));
    if(entry.isFile()&&entry.name.endsWith('.html')) found.push(relative);
  }
  return found;
}
test('UI-456 inventory covers every served HTML entrypoint including the fallback redirect',()=>{
  assert.deepEqual(discover().sort(),entries.slice().sort());
  for(const name of entries){
    const html=read(name);
    assert.match(html,/<meta name="viewport"[^>]*width=device-width/,name+' device viewport');
    assert.match(html,/src="(?:\.\.\/)*theme\.js(?:\?[^"<>]*)?"/,name+' inherits existing theme');
    if(name==='frontdesk/index.html'){
      const css=read('frontdesk/styles.css');
      for(const mode of ['light','dark'])assert.ok(css.includes(`html[data-theme="${mode}"] body.frontdesk-page`));
    }else assert.match(html,/href="(?:\.\.\/)*theme\.css(?:\?[^"<>]*)?"/,name+' loads palette');
  }
  const fallback=read('booking/admin/index.html');
  assert.match(fallback,/http-equiv="refresh" content="0; url=\.\.\/\.\.\/admin\/#booking"/);
  assert.match(fallback,/href="\.\.\/\.\.\/admin\/#booking"/);
});

test('UI-456 saved theme is applied before rendering every served entry, not deferred until after parsing',()=>{
 for(const name of entries){
  const html=read(name);
  const script=html.match(/<script\b[^>]*\bsrc="(?:\.\.\/)*theme\.js(?:\?[^"<>]*)?"[^>]*>/i);
  assert.ok(script,name+' theme initializer exists');
  assert.ok(script.index < html.indexOf('</head>'),name+' initializes before body');
  assert.doesNotMatch(script[0],/\s(?:defer|async)(?:\s|=|>)/i,name+' must not defer saved theme until after parsing');
 }
});
