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
  assert.match(css, /\[hidden\]\s*\{\s*display:\s*none\s*!important/);
  for (const id of hiddenIds) assert.match(html, new RegExp(`<[^>]+id="${id}"[^>]+\\bhidden\\b`), id);
  assert.ok(html.includes(`./${page}.js`), 'original authorization script is preserved');
});
