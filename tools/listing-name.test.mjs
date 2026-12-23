// Whose coordinate is it, when only one listing on the page published one? (#11)

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractFromStructuredData } from '../src/extract/tier1-structured-data.js';
import { exportableRecords } from '../src/lib/storage.js';
import { namedDocument } from './fake-dom.mjs';

const GEO = { '@type': 'GeoCoordinates', latitude: 38.7223, longitude: -9.1393 };
const listing = { '@type': 'Hotel', name: 'Hotel Avenida Palace' };
const related = { '@type': 'Hotel', name: 'Pensão Londres', geo: GEO };
const page = { title: 'Hotel Avenida Palace, Lisbon - Book now', headings: ['Hotel Avenida Palace'] };
const status = (names, ...blocks) => extractFromStructuredData(namedDocument(names, ...blocks)).status;

test('a related hotel’s coordinate is refused when the page is named after another listing', () => {
  assert.equal(status(page, listing, related), 'ambiguous');
  assert.equal(status(page, related, listing), 'ambiguous');
  // Accents and case do not matter.
  assert.equal(status({ headings: ['HÔTEL AVENIDA—PALACE'] }, related, listing), 'ambiguous');
});

test('pages that read correctly today still do', () => {
  assert.equal(status(page, { ...listing, geo: GEO }), 'found');
  assert.equal(status(page, { ...listing, geo: GEO }, { '@type': 'Hotel', name: 'Pensão Londres' }), 'found');
  // The Airbnb shape: several nodes without a location and one coordinate, unnamed or named like the page.
  assert.equal(status(page, listing, { '@type': 'VacationRental', geo: GEO }), 'found');
  assert.equal(status(page, listing, { ...related, name: 'Hotel Avenida Palace, Double Room' }), 'found');
  // The page is named after neither, or says nothing about itself: no evidence, so no refusal.
  assert.equal(status({ headings: ['Stays in Lisbon'] }, listing, related), 'found');
  // Titles end with the site's own name, and a node can describe the site.
  assert.equal(
    status({ title: 'Quarto com vista - StaySite', headings: ['Quarto com vista'] }, { '@type': 'LodgingBusiness', name: 'StaySite' }, related),
    'found',
  );
  assert.equal(status({}, listing, related), 'found');
});

test('odd names from the page do not break the read', () => {
  for (const name of [null, 7, '', '   ', ['Hotel'], { a: 1 }, 'x'.repeat(100_000)]) {
    assert.equal(status(page, listing, { ...related, name: 'Hotel Avenida Palace' }, { '@type': 'Hotel', name }), 'found');
  }
});

test('part of a word is not a name', () => {
  assert.equal(status({ headings: ['Palaces of Lisbon'] }, { '@type': 'Hotel', name: 'Palace' }, related), 'found');
});

test('the export says why the coordinate was refused', () => {
  const { reason } = extractFromStructuredData(namedDocument(page, listing, related));
  const [row] = exportableRecords([{ outcome: 'ambiguous', tiers: { tier1: 'ambiguous', tier1Reason: reason } }]);
  assert.equal(row.tiers.tier1Reason, reason);
});
