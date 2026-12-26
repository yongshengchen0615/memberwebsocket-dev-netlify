const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const bookingDir = path.join(__dirname, '..', 'booking');
class FakeNode {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.dataset = {};
    this.attributes = {};
    this.className = '';
    this.listeners = {};
    this.classList = {
      contains: (value) => this.className.split(/\s+/).includes(value),
      add: (value) => { if (!this.classList.contains(value)) this.className = (this.className + ' ' + value).trim(); },
    };
  }
  append(...nodes) { this.children.push(...nodes); }
  appendChild(node) { this.children.push(node); return node; }
  insertBefore(node, before) { this.children.splice(this.children.indexOf(before), 0, node); }
  setAttribute(key, value) { this.attributes[key] = String(value); }
  getAttribute(key) { return this.attributes[key]; }
  addEventListener(key, callback) { (this.listeners[key] ||= []).push(callback); }
  fire(key, event = {}) { (this.listeners[key] || []).forEach((callback) => callback(event)); }
  focus() { this.focused = true; }
}
function fixture() {
  const context = { window: {}, document: { createElement: (tag) => new FakeNode(tag) } };
  vm.runInNewContext(fs.readFileSync(path.join(bookingDir, 'service-category-picker.js'), 'utf8'), context);
  function picker(labels) {
    const container = new FakeNode('div');
    labels.forEach((label) => {
      const section = new FakeNode('section');
      section.className = 'service-info service-type-group booking-service-category';
      section.dataset.serviceCategory = label.toLowerCase();
      const heading = new FakeNode('strong');
      heading.textContent = label + '（3）';
      const reward = new FakeNode('small');
      const list = new FakeNode('div');
      list.className = 'service-picker';
      list.append(new FakeNode('article'));
      section.append(heading, reward, list);
      container.append(section);
    });
    return container;
  }
  return { ...context.window.BookingServiceCategoryPicker, picker };
}
const button = (section) => section.children.find((item) => item.classList.contains('service-category-trigger'));

test('AC-001: categories are collapsed with accessible buttons and targets', () => {
  const { enhance, picker } = fixture();
  const root = picker(['腳底', '身體指壓']);
  enhance(root, 0);
  assert.equal(root.classList.contains('booking-service-category-grid'), true);
  assert.equal(root.children[0].dataset.serviceCategoryOpen, 'false');
  assert.equal(button(root.children[0]).type, 'button');
  assert.equal(button(root.children[0]).children[0].textContent, '腳底（3）');
  assert.equal(button(root.children[0]).getAttribute('aria-expanded'), 'false');
  assert.equal(button(root.children[0]).getAttribute('aria-controls'), root.children[0].children[3].id);
});

test('AC-002: only one service category opens at a time', () => {
  const { enhance, picker } = fixture();
  const root = picker(['腳底', '身體指壓', '修腳']);
  enhance(root, 0);
  button(root.children[0]).fire('click');
  assert.equal(root.children[0].dataset.serviceCategoryOpen, 'true');
  button(root.children[1]).fire('click');
  assert.equal(root.children[0].dataset.serviceCategoryOpen, 'false');
  assert.equal(root.children[1].dataset.serviceCategoryOpen, 'true');
  button(root.children[1]).fire('click');
  assert.equal(root.children[1].dataset.serviceCategoryOpen, 'false');
});

test('AC-003: first and additional participants preserve independent category state on rerender', () => {
  const { enhance, picker } = fixture();
  const first = picker(['腳底', '身體指壓']);
  enhance(first, 0);
  button(first.children[1]).fire('click');
  const refreshed = picker(['腳底', '身體指壓']);
  enhance(refreshed, 0);
  assert.equal(refreshed.children[1].dataset.serviceCategoryOpen, 'true');
  const second = picker(['腳底', '身體指壓']);
  enhance(second, 1);
  assert.equal(second.children[1].dataset.serviceCategoryOpen, 'false');
});

test('AC-004: Escape collapses the category and restores trigger focus', () => {
  const { enhance, picker } = fixture();
  const root = picker(['腳底']);
  enhance(root, 1);
  const trigger = button(root.children[0]);
  trigger.fire('click');
  let stopped = false;
  root.fire('keydown', { key: 'Escape', preventDefault() {}, stopPropagation() { stopped = true; } });
  assert.equal(root.children[0].dataset.serviceCategoryOpen, 'false');
  assert.equal(trigger.focused, true);
  assert.equal(stopped, true);
});

test('AC-005: catalog-only enhancement is wired to both booking renderers with mobile choices flowing in the form', () => {
  const app = fs.readFileSync(path.join(bookingDir, 'app.js'), 'utf8');
  const group = fs.readFileSync(path.join(bookingDir, 'group-booking.js'), 'utf8');
  const html = fs.readFileSync(path.join(bookingDir, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(bookingDir, 'service-category-picker.css'), 'utf8');
  assert.match(app, /BookingServiceCategoryPicker\?\.enhance\(els\.servicePicker, 0\)/);
  assert.match(group, /BookingServiceCategoryPicker\?\.enhance\(choices, index\)/);
  assert.match(app, /if \(listClass === 'service-picker'\)/);
  assert.match(group, /if \(listClass === 'service-picker'\)/);
  const openRule = css.match(/\[data-service-category-open="true"\] > \.service-picker\s*\{([^}]+)\}/)?.[1] || '';
  assert.match(openRule, /display:\s*grid/);
  assert.doesNotMatch(openRule, /max-height|overflow-y|overscroll-behavior|-webkit-overflow-scrolling/);
  const helperAt = html.indexOf('service-category-picker.js?v=');
  assert.ok(helperAt >= 0 && helperAt < html.indexOf('group-booking.js?v='));
  assert.ok(helperAt < html.indexOf('./app.js?v='));
  assert.match(html, /service-category-picker\.css\?v=/);
});

test('R3: practice restore retains independent original categories and detached practice clicks cannot reopen one',()=>{
 const {enhance,picker,capturePracticeView,restorePracticeView}=fixture();
 const original=picker(['腳底','身體指壓']);enhance(original,0);
 button(original.children[1]).isConnected=true;button(original.children[1]).fire('click');
 const prior=capturePracticeView();
 const practice=picker(['腳底','身體指壓']);enhance(practice,0);
 const oldTrigger=button(practice.children[0]);oldTrigger.isConnected=true;oldTrigger.fire('click');
 const guest=picker(['腳底','身體指壓']);enhance(guest,1);button(guest.children[0]).fire('click');
 restorePracticeView(prior);
 oldTrigger.isConnected=false;oldTrigger.fire('click');
 const reopened=picker(['腳底','身體指壓']);enhance(reopened,0);
 assert.equal(button(reopened.children[1]).getAttribute('aria-expanded'),'true');
 assert.equal(button(reopened.children[0]).getAttribute('aria-expanded'),'false');
 const normalGuest=picker(['腳底','身體指壓']);enhance(normalGuest,1);
 assert.equal(button(normalGuest.children[0]).getAttribute('aria-expanded'),'false');
});
