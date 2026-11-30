const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root=path.resolve(__dirname,'..');
const read=file=>fs.readFileSync(path.join(root,file),'utf8');
const context=vm.createContext({window:{},document:{}});
vm.runInContext(read('event-ticket-ui.js'),context);
const {applyTierCardStyle}=context.window.EventTicketUI;

test('AC-TICKET-STYLE-001: only server-approved tier style keys can mark ticket cards and modals',()=>{
  const el={dataset:{}};
  for (const value of ['forest','midnight','ocean','sunset','lavender','rose','gold','platinum','mint','cherry']){
    applyTierCardStyle(el,{tierStyleKey:value,accent:'#e3e3e3'});
    assert.equal(el.dataset.tierCardStyle,value);
  }
  for (const value of ['url(javascript:alert(1))','custom','',null,undefined,'Forest']){
    applyTierCardStyle(el,{tierStyleKey:value});
    assert.equal(Object.hasOwn(el.dataset,'tierCardStyle'),false,'reject '+value);
  }
  applyTierCardStyle(el,{tierStyleKey:'gold'});
  applyTierCardStyle(el,{});
  assert.equal(Object.hasOwn(el.dataset,'tierCardStyle'),false,'reused modal is reset');
});

test('AC-TICKET-STYLE-002: CSS ten palettes are an exact copy of canonical member-card values',()=>{
  const member=read('member/styles.css');
  const ticket=read('event-ticket-ui.css');
  const r=/\.member-pass\.tier-style-([a-z]+)\s*\{\s*--pass-background:\s*(#[0-9a-f]{6});\s*--pass-accent:\s*(#[0-9a-f]{6});\s*--pass-soft:\s*(#[0-9a-f]{6});\s*\}/g;
  const entries=[...member.matchAll(r)];
  assert.equal(entries.length,10);
  for (const [,key,bg,accent,soft] of entries){
    const selector='[data-tier-card-style="'+key+'"]';
    assert.ok(ticket.includes(selector),'missing '+key);
    assert.ok(ticket.includes('--ticket-card-background: '+bg+'; --ticket-card-accent: '+accent+'; --ticket-card-soft: '+soft+';'),key);
  }
});

test('AC-TICKET-STYLE-003: real user ticket renderer and detail dialog use ticket-owned tierStyleKey',()=>{
  const ui=read('event-ticket-ui.js');
  const app=read('event/app.js');
  const html=read('event/index.html');
  assert.match(ui,/applyTierCardStyle\(card, ticket\)/);
  assert.match(app,/EventTicketUI\.applyTierCardStyle\(els\.ticketModal\.querySelector\('\.ticket-modal-card'\), ticket\)/);
  assert.match(html,/event-ticket-ui\.css\?v=[^"]*tier-card=|event-ticket-ui\.css\?v=[^"]*tier-card-/);
  assert.match(html,/event-ticket-ui\.js\?v=[^"]*tier-card=/);
  assert.doesNotMatch(ui,/ticket\.allowedTierKeys\s*\?\s*.*styleKey/,'do not derive tier permissions on client');
});

test('AC-TICKET-STYLE-006: lightweight DOM adapters without dataset keep existing ticket semantics',()=>{
  const stub={style:{setProperty(){}},className:'event-ticket'};
  assert.equal(applyTierCardStyle(stub,{tierStyleKey:'gold'}),stub);
  assert.equal(applyTierCardStyle(null,{tierStyleKey:'gold'}),null);
});
