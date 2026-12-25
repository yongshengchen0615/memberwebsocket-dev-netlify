const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const theme = read('theme.css').replace(/\/\*[\s\S]*?\*\//g, '');

// Resolve the actual root declarations in source order rather than duplicating
// palette values in the test. Browser fixtures independently inspect computed colors.
function palette(mode) {
  const vars = new Map();
  for (const match of theme.matchAll(/(?:^|\n)\s*(:root|html\[data-theme="(light|dark)"\])\s*\{([^}]+)\}/g)) {
    if (match[2] && match[2] !== mode) continue;
    for (const [, name, value] of match[3].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) vars.set(name, value.trim());
  }
  return name => {
    const seen = new Set();
    while (name.startsWith('--')) {
      assert.ok(!seen.has(name), `cyclic CSS variable ${name}`);
      seen.add(name);
      const value = vars.get(name);
      assert.ok(value, `missing ${name}`);
      name = /^var\((--[\w-]+)\)$/.exec(value)?.[1] || value;
    }
    if (/^#[\da-f]{6}$/i.test(name)) return [1,3,5].map(i => parseInt(name.slice(i,i+2),16)).concat(1);
    const rgba = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)$/.exec(name);
    assert.ok(rgba, `unsupported color ${name}`);
    return rgba.slice(1,4).map(Number).concat(rgba[4] === undefined ? 1 : Number(rgba[4]));
  };
}
function contrast(fg, bg) {
  const rgb = fg.slice(0,3).map((channel, i) => channel * fg[3] + bg[i] * (1-fg[3]));
  const luminance = color => color.slice(0,3).map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v+.055)/1.055)**2.4).reduce((total,v,i) => total+v*[.2126,.7152,.0722][i],0);
  const a = luminance(rgb), b = luminance(bg);
  return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
}

for (const mode of ['light','dark']) {
  test(`UI-456 ${mode}: visible keyboard focus has >=3:1 contrast against actual base surfaces`, () => {
    const resolve = palette(mode);
    for (const surface of ['--theme-bg','--theme-surface','--theme-surface-raised','--theme-surface-muted']) {
      const ratio = contrast(resolve('--theme-focus-ring'),resolve(surface));
      assert.ok(ratio >= 3, `${mode} ${surface}: focus contrast ${ratio.toFixed(2)}:1`);
    }
  });
  test(`UI-456 ${mode}: ordinary field placeholder text has >=4.5:1 on base surfaces`, () => {
    const resolve = palette(mode);
    for (const surface of ['--theme-surface','--theme-surface-raised','--theme-surface-muted']) {
      const ratio = contrast(resolve('--theme-placeholder'),resolve(surface));
      assert.ok(ratio >= 4.5, `${mode} ${surface}: placeholder contrast ${ratio.toFixed(2)}:1`);
    }
  });
}

test('UI-456 booking helper, labels and weekday text follow readable shared palette in both themes',()=>{
  const css=read('booking/booking-typography.css');
  // The exact dark booking offers screenshot had dark-green fixed helper
  // text on #252b27 (3.04:1); use existing semantic tokens, not another palette.
  for(const [name,next] of [['text','text'],['text-strong','text'],['text-muted','text-muted'],['text-soft','text-subtle']]){
    assert.match(css,new RegExp(`--booking-${name}:\\s*var\\(--theme-${next}(?:,\\s*[^)]+)?\\);`));
    for(const mode of ['light','dark']){
      const resolve=palette(mode);
      for(const surface of ['--theme-surface','--theme-surface-raised','--theme-surface-muted'])assert.ok(contrast(resolve('--theme-'+next),resolve(surface))>=4.5,`${mode} ${name} ${surface}`);
    }
  }
  assert.match(css,/\.booking-confirm-summary \.booking-confirm-contact-formatted\s*\{[^}]*background:\s*var\(--theme-surface-raised/);
});

test('UI-456 login loading copy is readable before the theme script runs and in both saved themes',()=>{
  assert.match(theme,/html:not\(\[data-theme\]\) \.state-view\.login-loading p:not\(\.kicker\)\s*\{\s*color:\s*var\(--theme-text\)/);
  assert.match(theme,/html\[data-theme\] \.state-view\.login-loading p:not\(\.kicker\)\s*\{\s*color:\s*var\(--theme-text-muted\)/);
  for(const mode of ['light','dark']){
    const resolve=palette(mode);
    assert.ok(contrast(resolve('--theme-text-muted'),resolve('--theme-bg'))>=4.5,`${mode} loading text`);
  }
});

test('UI-456 membership tier default/loading card keeps its own readable palette before the tier is loaded',()=>{
  assert.match(theme,/html\[data-theme\] \.membership-progress :where\([^)]*\.membership-progress-kicker[^)]*\)\s*\{\s*color:\s*var\(--membership-card-soft\)/);
  const css=read('member/membership-progress.css');
  for(const [,bg,soft] of css.matchAll(/--membership-card-background:\s*(#[0-9a-f]{6});[^}]*?--membership-card-soft:\s*(#[0-9a-f]{6});/gi)){
    const parse=h=>[1,3,5].map(i=>parseInt(h.slice(i,i+2),16)).concat(1);
    assert.ok(contrast(parse(soft),parse(bg))>=4.5,`${soft} on ${bg}`);
  }
});

for (const [page, hiddenIds] of [
  ['merchant-admin-request', ['submitMerchantAdminRequest']],
  ['merchant-notification-self', ['bindingLink','bindingCountdown','finishBinding']],
  ['notification-recipient-link', ['retryRecipientLink','closeRecipientLink']],
]) test(`UI-456 ${page}: auth screen inherits saved/system theme without altering hidden actions`, () => {
  const html = read(`admin/${page}.html`);
  assert.match(html, /href="\.\.\/theme\.css\?v=/);
  assert.match(html, /src="\.\.\/theme\.js\?v=/);
  assert.match(html, /href="\.\/standalone-auth\.css\?v=/);
  assert.match(html, /<body class="line-auth-standalone">/);
  const css = read('admin/standalone-auth.css');
  assert.match(css, /background:\s*var\(--theme-bg\)/);
  assert.match(css, /background:\s*var\(--theme-surface-raised\)/);
  assert.match(css, /color:\s*var\(--theme-text\)/);
  assert.match(css, /font:\s*1rem\/1\.65/,'ordinary text follows the browser root text preference');
  assert.match(css, /\[hidden\]\s*\{\s*display:\s*none\s*!important/);
  for (const id of hiddenIds) assert.match(html, new RegExp(`<[^>]+id="${id}"[^>]+\\bhidden\\b`), id);
  assert.ok(html.includes(`./${page}.js`), 'original authorization script is preserved');
});

test('UI-456 member onboarding and profile edit input boundaries use the readable control outline, not decorative border',()=>{
 const selectors=['#profileSetupView :where(','#memberView :where('];
 const matches=[...theme.matchAll(/html\[data-theme\] (#profileSetupView|#memberView) :where\(([\s\S]*?)\)\s*\{([^}]+)\}/g)];
 for(const [scope,required] of [['#profileSetupView','.date-input-shell'],['#memberView','.profile-edit-modal input']]){
  const match=matches.find(m=>m[1]===scope&&m[2].includes(required)&&m[3].includes('border-color'));
  assert.ok(match,scope+' explicit field style found');
  assert.match(match[3],/border-color:\s*var\(--md-sys-color-outline\)/,scope+' enabled field outline');
 }
 for(const mode of ['light','dark']){
  const resolve=palette(mode);
  for(const surface of ['--theme-surface','--theme-surface-raised','--theme-surface-muted'])assert.ok(contrast(resolve('--md-sys-color-outline'),resolve(surface))>=3,mode+' '+surface+' control boundary');
 }
});

test('UI-456 independent frontdesk and settings enabled input borders use a neutral readable control color',()=>{
 const css=read('frontdesk/styles.css');
 const scopes=['.frontdesk-settings','.frontdesk-page .frontdesk-phone-form','.frontdesk-page .frontdesk-rejection-field','.frontdesk-page .frontdesk-rejection-form'];
 const control=css.split('/* UI-456 necessary frontdesk input boundaries */')[1]||'';
 for(const scope of scopes)assert.ok(control.includes(scope),scope+' needs readable input boundaries');
 assert.match(control,/border-color:\s*var\(--fd-muted\)/);
 assert.match(control,/outline:\s*3px solid var\(--fd-primary\)/);
 assert.match(control,/:not\(\[type=checkbox\]\)/);
 assert.match(control,/:not\(:disabled\)/);
 // The four actual explicit shell/modal themes must keep their original
 // neutral text color readable on the field fill. Decorative borders are
 // not a substitute for a visible input boundary.
 const blocks=[...css.matchAll(/(?:html\[data-theme="(?:dark|light)"\] )?\.frontdesk-page \.(?:frontdesk-shell|frontdesk-modal-backdrop)\s*\{([^}]+)\}/g)];
 let compared=0;
 for(const [,block] of blocks){
  const card=block.match(/--fd-card:\s*(#[0-9a-f]{3,6});/i)?.[1];
  const muted=block.match(/--fd-muted:\s*(#[0-9a-f]{3,6});/i)?.[1];
  if(!card||!muted)continue;
  const parse=x=>{if(x.length===4)x='#'+x.slice(1).split('').map(y=>y+y).join('');return [1,3,5].map(i=>parseInt(x.slice(i,i+2),16)).concat(1)};
  assert.ok(contrast(parse(muted),parse(card))>=3,muted+' on '+card);
  compared++;
 }
 assert.ok(compared>=4,'actual shell/modal palettes');
 for(const mode of ['light','dark'])assert.ok(contrast(palette(mode)('--theme-text-muted'),palette(mode)('--theme-surface-raised'))>=3);
});

test('UI-456 root technician vacation selected date uses a readable foreground/background pair in both themes',()=>{
  const css=read('platform/platform.css');
  const selected=css.match(/\.root-settings-vacation-days button\[aria-pressed="true"\]\s*\{([^}]+)\}/)?.[1];
  assert.ok(selected,'actual selected date style');
  // The original white label on --ink flips to nearly white on white in dark mode.
  for(const mode of ['light','dark']){
    const resolve=palette(mode);
    const lookup=key=>{
      const value=selected.match(new RegExp('(?:^|;)\\s*'+key+'\\s*:\\s*([^;]+)'))[1].trim();
      const token=/^var\((--[\w-]+)(?:,\s*[^)]+)?\)$/.exec(value)?.[1];
      if(token==='--platform-primary')return resolve('--ui-primary');
      if(token==='--platform-on-primary')return resolve('--ui-primary-contrast');
      if(token)return resolve(token);
      const hex=value.length===4?value.slice(1).split('').map(c=>c+c).join(''):value.slice(1);
      return [0,2,4].map(i=>parseInt(hex.slice(i,i+2),16)).concat(1);
    };
    const ratio=contrast(lookup('color'),lookup('background'));
    assert.ok(ratio>=4.5,mode+' selected date contrast '+ratio.toFixed(2)+':1');
    assert.ok(contrast(lookup('background'),resolve('--theme-surface-muted'))>=3,mode+' selected date distinct from unselected');
  }
  assert.match(css,/\.root-settings-vacation-days button\[data-changed="true"\][^{]*\{[^}]*outline:\s*2px dashed currentColor/);
});
