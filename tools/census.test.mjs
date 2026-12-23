// The counts that decide how strict the address and coordinate rules should be. (#12, #11)

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { runExtraction } from '../src/extract/index.js';
import { exportableRecords } from '../src/lib/storage.js';
import { fakeDocument, scriptNode, textNode } from './fake-dom.mjs';

const hotel = (streetAddress, rest = {}) => ({
  '@type': 'Hotel',
  name: 'Example Hotel',
  address: { '@type': 'PostalAddress', streetAddress, addressLocality: 'Exampleton', postalCode: 'EX1 2AB', addressCountry: 'GB' },
  ...rest,
});
const page = (blocks, shown = {}) => fakeDocument({
  'script[type="application/ld+json"]': blocks.map((b) => scriptNode(JSON.stringify(b))),
  ...shown,
});
const census = (...args) => runExtraction(page(...args), { census: true }).census;

test('counts listings, and what each one gives', () => {
  const c = census([
    hotel('12 Example Street'),
    hotel('12 Example Street'), // the same listing again
    { '@type': 'Hotel', name: 'Nearby' },
    { '@type': 'Hotel', geo: { latitude: 51.5, longitude: -0.12 } },
  ]);
  assert.deepEqual(
    [c.lodgingNodes, c.listings, c.withPoint, c.withAddress, c.bare, c.pointUnnamed],
    [4, 3, 1, 1, 1, 1],
  );
});

test('tells a house number from a road, and says when only the postcode carried it', () => {
  const of = (street) => { const c = census([hotel(street)]); return [c.streets, c.streetsNumbered, c.streetsByPostcode]; };
  assert.deepEqual(of('12 Example Street'), [1, 1, 0]);
  assert.deepEqual(of('Oxford Street'), [1, 0, 1]);
  assert.deepEqual(of('Route 66'), [1, 0, 1]);
  assert.deepEqual(of(''), [0, 0, 0]);
});

test('the first address is another hotel, and a later one is the listing', () => {
  const c = census([hotel('12 Example Street')], {
    '[itemprop="address"]': [textNode('9 Other Road, Exampleton'), textNode('12 Example Street, Exampleton')],
  });
  assert.deepEqual([c.addressesShown, c.addressesDistinct, c.addressesMatching, c.firstMatches], [2, 2, 1, false]);
});

test('one address is one address: the same element twice, a wrapper, other punctuation', () => {
  const inner = textNode('12 Example Street, Exampleton');
  const wrapper = { ...textNode('Address: 12 Example Street, Exampleton'), contains: (n) => n === inner };
  const c = census([hotel('12 Example Street')], {
    '[itemprop="address"]': [inner],
    '[class*="address" i]': [wrapper, inner, textNode('12 Example Street - EXAMPLETON')],
  });
  assert.deepEqual([c.addressesShown, c.addressesDistinct, c.firstMatches], [2, 1, true]);
});

test('nothing to compare is null, not a disagreement', () => {
  const shown = { address: [textNode('12 Example Street, Exampleton')] };
  assert.equal(census([], shown).firstMatches, null);
  assert.equal(census([], shown).listings, 0);
  assert.equal(census([hotel('')], shown).addressesMatching, null);
  assert.equal(census([hotel('12 Example Street')]).firstMatches, null);
});

test('only when asked, and the reading itself does not change', () => {
  const doc = page([hotel('12 Example Street')], { address: [textNode('12 Example Street, Exampleton')] });
  const plain = runExtraction(doc);
  const counted = runExtraction(doc, { census: true });
  assert.equal(plain.census, null);
  assert.deepEqual([counted.result, counted.tiers], [plain.result, plain.tiers]);
  assert.ok(!/example/i.test(JSON.stringify(counted.census)));
});

test('the export keeps whole numbers and one yes or no, and drops the rest', () => {
  const [out] = exportableRecords([{
    census: { listings: 2, bare: '1 Example Street', addressesShown: 5000, withPoint: 1.5, firstMatches: 'yes', text: 'Example Hotel' },
  }]);
  assert.equal(out.census.listings, 2);
  assert.equal(out.census.addressesShown, 99);
  assert.equal(out.census.withPoint, null);
  assert.equal(out.census.bare, null);
  assert.equal(out.census.firstMatches, null);
  assert.ok(!('text' in out.census));
  assert.equal(exportableRecords([{ census: null }])[0].census, null);
});

test('a listing that contradicts itself is not counted at all', () => {
  const c = census([hotel('12 Example Street', {
    geo: [{ latitude: 51.5, longitude: -0.12 }, { latitude: 48.8, longitude: 2.35 }],
  })]);
  assert.equal(c.listings, undefined);
  assert.equal(exportableRecords([{ census: c }])[0].census.bare, null);
});

test('the counting is not part of the reading time', () => {
  const real = performance.now;
  let now = 0;
  performance.now = () => now;
  try {
    const slow = { get textContent() { now += 100; return '12 Example Street, Exampleton'; } };
    const doc = page([hotel('12 Example Street')], { address: [slow, { ...textNode('9 Other Road, Exampleton') }] });
    now = 0;
    const alone = runExtraction(doc).timing.totalMs;
    now = 0;
    assert.equal(runExtraction(doc, { census: true }).timing.totalMs, alone);
    assert.ok(now > alone, 'the count did read the page again');
  } finally {
    performance.now = real;
  }
});

const source = await import('node:fs').then((fs) => fs.readFileSync(new URL('../src/content.js', import.meta.url), 'utf8'));
test('the page script reports that time, not its own clock', () => {
  assert.match(source, /totalMs: extraction\.timing\.totalMs/);
});
