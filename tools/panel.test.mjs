// The panel a person sees, run on a DOM small enough to read here. (#29, #42)

import { test } from 'node:test';
import assert from 'node:assert/strict';

const node = (tag) => ({
  tag, children: [], textContent: '', attributes: {}, listeners: {},
  appendChild(child) { this.children.push(child); return child; },
  replaceChildren(...kids) { this.children = kids; },
  addEventListener(type, fn) { this.listeners[type] = fn; },
  setAttribute(name, value) { this.attributes[name] = value; },
});
const all = (n) => [n, ...n.children.flatMap(all)];
const texts = (n) => all(n).map((x) => x.textContent).filter(Boolean);
const button = (n, label) => all(n).find((x) => x.tag === 'button' && x.textContent === label);
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

globalThis.document = { createElement: node, createTextNode: (text) => Object.assign(node('#text'), { textContent: text }) };

async function panel(gyms, read = async () => ({ result: { status: 'found', lat: 43.65, lon: -79.38 } })) {
  const calls = { reads: 0, searches: 0 };
  globalThis.chrome = {
    permissions: { request: async () => true },
    storage: { local: { get: async () => ({}) }, session: { get: async () => ({}) } },
    tabs: { query: async () => [{ id: 1 }], sendMessage: () => { calls.reads += 1; return read(); } },
  };
  globalThis.fetch = async () => {
    calls.searches += 1;
    return { ok: true, text: async () => JSON.stringify({ searchRadiusMetres: 5000, gyms }) };
  };
  const { renderPanel } = await import('../src/popup/panel.js');
  const root = node('main');
  await renderPanel(root);
  return { root, calls };
}

const GYM = { name: 'Hone', distanceMetres: 1395, path: '/book/gyms/ca/ontario/toronto/hone' };

test('an answer without passes or hours claims nothing about them', async () => {
  const { root } = await panel([GYM]);
  button(root, 'Find gyms near this stay').listeners.click();
  await settle();
  assert.ok(texts(root).includes('Hone'));
  for (const label of ['Open now', 'Day', '3 day', 'Year']) assert.equal(button(root, label), undefined, label);
});

test('a 3-day pass shows and filters', async () => {
  const { root } = await panel([
    { ...GYM, passes: [{ kind: 'three_day', price: 30, currency: 'USD' }] },
    { ...GYM, name: 'Other', passes: [{ kind: 'day', price: 12, currency: 'USD' }, { kind: 'weekend', price: 1, currency: 'USD' }] },
  ]);
  button(root, 'Find gyms near this stay').listeners.click();
  await settle();
  assert.equal(button(root, 'Week').disabled, true);
  assert.equal(button(root, 'Week').title, 'No gym near here sells this pass');
  button(root, '3 day').listeners.click();
  assert.ok(texts(root).includes('Hone'));
  assert.ok(!texts(root).includes('Other'), 'a kind nobody uses is not another name for it');
  button(root, '3 day').listeners.click(); // module state: leave it as it was
});

test('one gym without passes: a missing kind is unknown, not unsold', async () => {
  const { root } = await panel([GYM, { ...GYM, name: 'Other', passes: [{ kind: 'day', price: 12, currency: 'USD' }] }]);
  button(root, 'Find gyms near this stay').listeners.click();
  await settle();
  assert.equal(button(root, 'Year').disabled, true);
  assert.equal(button(root, 'Year').title, undefined);
});

test('the press answers at once, and a second press starts nothing', async () => {
  let finish;
  const { root, calls } = await panel([GYM], () => new Promise((resolve) => { finish = resolve; }));
  const find = button(root, 'Find gyms near this stay');
  find.listeners.click();
  await settle();
  assert.ok(texts(root).includes('Reading this page…'));
  assert.equal(button(root, 'Find gyms near this stay'), undefined);
  finish({ result: { status: 'found', lat: 43.65, lon: -79.38 } });
  await settle();
  assert.deepEqual(calls, { reads: 1, searches: 1 });
  assert.ok(texts(root).includes('Hone'));
});
