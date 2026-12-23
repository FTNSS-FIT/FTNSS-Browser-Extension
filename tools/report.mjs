#!/usr/bin/env node
// Turns an exported measurement file into the numbers the phase 1 decision is made on.
//
//   node tools/report.mjs measurements/ftnss-phase1-2026-08-04.json
//
// Reports MISS and WRONG separately, always. They are different failures: a miss is the panel
// honestly saying it could not read the page, which is acceptable behaviour. A wrong is a gym
// pinned next to the wrong hotel, which is the panel lying with confidence. Collapsing them into
// one "accuracy" figure is how a project ships on a number that looked fine.

import { readFileSync } from 'node:fs';
import { TRANSMIT_KM } from '../src/lib/geo.js';

const LATENCY_BUDGET_MS = 800;
const EXTRACT_BUDGET_MS = 150;

const path = process.argv[2];
if (!path) {
  console.error('usage: node tools/report.mjs <exported-measurements.json>');
  process.exit(2);
}

let records;
try {
  records = JSON.parse(readFileSync(path, 'utf8'));
} catch (err) {
  console.error(`could not read ${path}: ${err.message}`);
  process.exit(2);
}
if (!Array.isArray(records) || records.length === 0) {
  console.error('no records in that file');
  process.exit(2);
}

const pct = (n, d) => (d === 0 ? '—' : `${((n / d) * 100).toFixed(1)}%`);

function quantile(values, q) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor(q * sorted.length));
  return sorted[idx];
}

function summarise(allRows, label) {
  // A row logged BEFORE the reader gave up, that found no coordinate, is not evidence of absence:
  // the coordinate may have appeared a second later. Counting those as completed extraction
  // failures overstates the failure rate — and the button is deliberately available throughout, so
  // this has to be handled in the statistics rather than by blocking the click.
  // (Codex review, PR #6.)
  const inconclusive = allRows.filter((r) => r.settled === false && r.outcome !== 'found');
  const rows = allRows.filter((r) => !inconclusive.includes(r));
  const total = rows.length;
  const outcome = (name) => rows.filter((r) => r.outcome === name).length;

  console.log(`\n${label}  (n=${total} conclusive of ${allRows.length} logged)`);
  if (inconclusive.length > 0) {
    console.log(
      `  ${inconclusive.length} logged before the reader finished, with no coordinate — excluded from every rate below,`,
    );
    console.log('  because a coordinate may have appeared after the click. Not evidence of absence.');
  }

  // ── WHAT WE COULD EXTRACT ──────────────────────────────────────────────────
  // Mechanical, measured on every logged page. This is the high-volume number.
  console.log('  EXTRACTION (conclusive pages only)');
  console.log(`    coordinate                ${pct(outcome('found'), total)}   ${outcome('found')}/${total}`);
  console.log(`    address only              ${pct(outcome('found_address'), total)}   — geocodable, no point`);
  console.log(`    ambiguous (page disagreed) ${pct(outcome('ambiguous'), total)}`);
  console.log(`    nothing                   ${pct(outcome('not_found'), total)}`);

  const tierOf = (n) => rows.filter((r) => r.result?.tier === n).length;
  console.log(
    `    answered by tier          1: ${pct(tierOf(1), total)}  2: ${pct(tierOf(2), total)}  3: ${pct(tierOf(3), total)}`,
  );

  // WHY THE TIERS GAVE UP. The most useful output of this phase: "no coordinates published" is a
  // finding about the site, "coordinates present but refused" is a finding about us, and they call
  // for opposite responses.
  for (const [tier, field] of [
    ['tier 1', 'tier1Reason'],
    ['tier 2', 'tier2Reason'],
    ['tier 3', 'tier3Reason'],
  ]) {
    const counts = new Map();
    for (const r of rows) {
      const reason = r.tiers?.[field];
      if (!reason) continue;
      counts.set(reason, (counts.get(reason) ?? 0) + 1);
    }
    if (counts.size === 0) continue;
    console.log(`    why ${tier} gave up:`);
    for (const [reason, n] of [...counts].sort((a, b) => b[1] - a[1])) {
      console.log(`        ${pct(n, total).padStart(6)}  ${reason}`);
    }
  }

  const unsettled = rows.filter((r) => r.settled === false).length;
  // NOT a warning by itself. On a site that never publishes a coordinate this is 100% by definition —
  // the reader keeps looking for something that is not there, and logging before it times out is the
  // correct thing to do, not a compromised reading. It matters only for `nothing found` outcomes,
  // where a coordinate genuinely might have been a moment away.
  if (unsettled > 0) {
    console.log(
      `    logged before the reader gave up  ${pct(unsettled, total)}`,
    );
  }

  // ── CAN THE PAGES WITHOUT COORDINATES BE GEOCODED, AND HOW SAFELY? ─────────
  //
  // The question DECISIONS 13 turns on. Geocoding a street address gives away the listing identity,
  // which is exactly what the architecture promises we cannot learn — so the only acceptable form is
  // coarse: postcode plus country, never the street. That is only possible if the page publishes
  // those components SEPARATELY, which a scraped address string cannot tell us.
  const needsGeocoding = rows.filter((r) => r.outcome === 'found_address' || r.outcome === 'not_found');
  if (needsGeocoding.length > 0) {
    const withComponents = needsGeocoding.filter((r) => r.addressComponents != null);
    const coarse = withComponents.filter(
      (r) => r.addressComponents.postalCode && r.addressComponents.countryParsed,
    );
    const streetOnly = withComponents.filter(
      (r) =>
        r.addressComponents.street &&
        !(r.addressComponents.postalCode && r.addressComponents.countryParsed),
    );

    console.log(`  GEOCODING VIABILITY (${needsGeocoding.length} pages with no coordinate)`);
    console.log(
      `    structured address published   ${pct(withComponents.length, needsGeocoding.length)}`,
    );
    console.log(
      `    COARSE-geocodable (postcode + country, no street)   ${pct(coarse.length, needsGeocoding.length)}`,
    );
    if (streetOnly.length > 0) {
      console.log(
        `    street only — would require sending the address   ${pct(streetOnly.length, needsGeocoding.length)}`,
      );
    }

    // The per-country split is gone with the country code itself — see storage.js. The finding it
    // produced is recorded in DECISIONS 13: postcode precision is not comparable across markets, so
    // "coarse-geocodable" means something different in each. That does not need re-deriving from
    // every future session.
    // PUBLISHED BUT UNPARSED is a finding about US; absent is a finding about the site. Collapsing
    // them would have hidden that Booking publishes a country on every page and we were failing to
    // read it.
    // Our bug and their absence are different findings, and neither is usable — but only one of
    // them is fixable by us.
    const unreadable = withComponents.filter(
      (r) => r.addressComponents.countryPublished && !r.addressComponents.countryParsed,
    );
    if (unreadable.length > 0) {
      console.log(
        `    ⚠ country published but unreadable   ${pct(unreadable.length, withComponents.length)}  — our parser, not their markup`,
      );
    }
    const absent = withComponents.filter((r) => !r.addressComponents.countryPublished);
    if (absent.length > 0) {
      console.log(`    country genuinely absent       ${pct(absent.length, withComponents.length)}`);
    }
  }

  // ── WHAT THE PAGE DESCRIBES ────────────────────────────────────────────────
  //
  // Two attribution rules are waiting on these. See "Still open" in docs/PHASE-1-FINDINGS.md.
  const counted = rows.filter((r) => r.census != null);
  if (counted.length > 0) {
    const share = (label, test, of = () => true) => {
      const base = counted.filter((r) => of(r.census));
      const n = base.filter((r) => test(r.census)).length;
      console.log(`    ${label.padEnd(58)}${pct(n, base.length)}   ${n}/${base.length}`);
    };
    console.log(`  WHAT THE PAGE DESCRIBES (${counted.length} pages counted)`);
    share('more than one listing in the structured data', (c) => c.listings > 1, (c) => c.listings != null);
    share('a listing with neither a coordinate nor an address', (c) => c.bare > 0, (c) => c.listings != null);
    share('a coordinate whose listing has no name', (c) => c.pointUnnamed > 0, (c) => c.withPoint > 0);
    share('more than one address on screen', (c) => c.addressesDistinct > 1, (c) => c.addressesShown > 0);
    // The open risk: both could describe a related hotel, and the listing's own address comes later.
    share('first address on screen matches, and others differ', (c) => c.addressesMatching < c.addressesShown, (c) => c.firstMatches === true);
    share('first address on screen is not the structured one', (c) => c.firstMatches === false, (c) => c.firstMatches != null);
    share('  and a later one is', (c) => c.addressesMatching > 0, (c) => c.firstMatches === false);
    share('a street without a building number', (c) => c.streetsNumbered < c.streets, (c) => c.streets > 0);
    share('  accepted because of its postcode', (c) => c.streetsByPostcode > 0, (c) => c.streets > 0 && c.streetsNumbered < c.streets);
  }

  // ── WHETHER IT WAS RIGHT ───────────────────────────────────────────────────
  //
  // A SEPARATE denominator, stated every time. Only a person can say whether a coordinate is the
  // right place, so this is measured on a subsample — and an extraction rate over 100 pages beside
  // a correctness rate over 12 must never read as one number.
  const withCoordinate = rows.filter((r) => r.outcome === 'found');
  const verified = withCoordinate.filter((r) => r.verified === 'correct' || r.verified === 'wrong');
  const correct = verified.filter((r) => r.verified === 'correct');
  const wrong = verified.filter((r) => r.verified === 'wrong').length;

  console.log(`  CORRECTNESS (verified subsample: n=${verified.length} of ${withCoordinate.length} with a coordinate)`);
  if (verified.length === 0) {
    console.log('    NOT MEASURED — nothing was verified, so the wrong-rate is unknown.');
    console.log('    The wrong-rate is the number that decides this project. Verify some.');
  } else {
    console.log(`    correct                   ${pct(correct.length, verified.length)}   ${correct.length}/${verified.length}`);
    console.log(`    WRONG                     ${pct(wrong, verified.length)}   ${wrong}/${verified.length}   <- must be ~0`);
    // A verdict that disagrees with its own measurement is worth surfacing, because it is the one
    // thing in this dataset a person can get wrong in a way no other check catches. On the first
    // verification session a coordinate was marked WRONG whose measured error was 42m — inside the
    // grid cell, so rounding erases it — and that single row drove the reported wrong-rate to 100%.
    // Derived, not literal: this threshold is "inside the grid cell", so it has to move when the
    // grid does or it starts flagging the wrong rows.
    const cell = TRANSMIT_KM * 1000;
    // A measured error smaller than the cell does NOT mean rounding erased it — two points a metre
    // apart can straddle a boundary and land 333m apart. Without the rounded points we cannot say,
    // and records do not carry the exact coordinate by design. So this flags rows worth RE-CHECKING
    // rather than asserting they were fine, which is the strongest claim the stored data supports.
    // (Codex review, PR #8.)
    const disputed = rows.filter(
      (r) => r.verified === 'wrong' && Number.isFinite(r.errorMetres) && r.errorMetres <= cell,
    );
    if (disputed.length > 0) {
      console.log(
        `    ⚠ ${disputed.length} marked WRONG with a measured error under ${cell}m (the cell size):`,
      );
      for (const r of disputed) {
        console.log(`        ${r.errorMetres}m — likely inconsequential, though only re-checking can confirm`);
      }
      console.log('      An error this small usually cannot change which gyms are shown. Worth re-checking.');
    }
    if (verified.length < 10) {
      console.log(`    ⚠ ${verified.length} verified is too few to trust this rate.`);
    }
  }

  // ── LATENCY ────────────────────────────────────────────────────────────────
  const latencyOf = (r) => r.timing?.readingReadyMs;
  const navigationDelay = (r) => r.timing?.navigationDelayMs ?? 0;
  const probeDelay = (r) => r.timing?.probeDelayMs ?? 0;
  // The two bound the true value from OPPOSITE sides and must not be summed.
  const worstCase = (r) => (Number.isFinite(latencyOf(r)) ? latencyOf(r) + navigationDelay(r) : NaN);
  const bestCase = (r) =>
    Number.isFinite(latencyOf(r)) ? Math.max(0, latencyOf(r) - probeDelay(r)) : NaN;

  const timed = withCoordinate.filter((r) => Number.isFinite(worstCase(r)) && Number.isFinite(r.timing?.totalMs));
  const inBudget = timed.filter(
    (r) => worstCase(r) <= LATENCY_BUDGET_MS && r.timing.totalMs <= EXTRACT_BUDGET_MS,
  ).length;
  // Best case inside the budget and worst case outside: we cannot say which side it fell, and
  // guessing either way biases the headline number.
  const straddling = timed.filter(
    (r) => bestCase(r) <= LATENCY_BUDGET_MS && worstCase(r) > LATENCY_BUDGET_MS,
  ).length;

  const readyTimes = timed.map(worstCase).filter(Number.isFinite);
  const extractTimes = rows.map((r) => r.timing?.totalMs).filter(Number.isFinite);
  const ms = (v) => (v == null ? 'unmeasured' : `${v}ms`);

  console.log(`  LATENCY (of ${withCoordinate.length} coordinate reads, ${timed.length} timed)`);
  console.log(`    inside budget             ${pct(inBudget, timed.length)}`);
  if (straddling > 0) {
    console.log(`    straddles the budget      ${pct(straddling, timed.length)}  — error bar spans it, not counted`);
  }
  console.log(
    `    reading ready  p50 ${ms(quantile(readyTimes, 0.5))}   p95 ${ms(quantile(readyTimes, 0.95))}   (budget ${LATENCY_BUDGET_MS}ms)`,
  );
  console.log(
    `    extraction     p50 ${ms(quantile(extractTimes, 0.5))}   p95 ${ms(quantile(extractTimes, 0.95))}   (budget ${EXTRACT_BUDGET_MS}ms)`,
  );
  // WHOSE FAULT THE LATENCY IS. Without this split, a p50 over budget reads as an extraction problem
  // when it is usually the page taking its time to reach document_idle — which no change of ours can
  // fix, and which the product's panel would wait for too.
  const startTimes = timed.map((r) => r.timing?.scriptStartedMs).filter(Number.isFinite);
  if (startTimes.length > 0) {
    console.log(
      `    of which, waiting for the page  p50 ${ms(quantile(startTimes, 0.5))}   p95 ${ms(quantile(startTimes, 0.95))}`,
    );
    console.log('      (time until a content script may run at all — a fact about the site, not us)');
  }

  // ── THE HIT RATE ───────────────────────────────────────────────────────────
  //
  // The INTERSECTION, computed explicitly. Splitting the report into extraction and correctness
  // sections lost this, and the separate percentages can hide the answer completely: if every
  // correct coordinate is slow and every fast coordinate is wrong, both lines look healthy and the
  // true hit rate is zero. A hit is a coordinate that a person verified as correct AND that arrived
  // inside both budgets, with straddling and unmeasured rows excluded because neither can be shown
  // to qualify. (Codex review, PR #6.)
  const hits = verified.filter(
    (r) =>
      r.verified === 'correct' &&
      Number.isFinite(worstCase(r)) &&
      Number.isFinite(r.timing?.totalMs) &&
      worstCase(r) <= LATENCY_BUDGET_MS &&
      r.timing.totalMs <= EXTRACT_BUDGET_MS,
  ).length;

  // TWO RATES, AND ONLY ONE OF THEM IS THE PHASE 1 NUMBER.
  //
  // Dividing hits by the verified subsample gives a rate CONDITIONAL on having got a coordinate and
  // having checked it. Labelling that "the phase 1 number" was badly wrong: one verified fast
  // coordinate among a hundred logged pages would have reported 100%, while 99 of those pages
  // produced no coordinate at all. That is precisely the number that would greenlight phase 2 on a
  // sample that says the opposite. (Codex review, PR #6.)
  //
  // The overall rate is the product of the stages, and the correctness stage is SAMPLED — so it is
  // an estimate, and is printed as one, with the assumption it rests on stated.
  console.log('  HIT RATE');
  if (verified.length === 0) {
    console.log('    NOT COMPUTABLE — nothing was verified. Extraction alone cannot give a hit rate.');
  } else {
    console.log(
      `    conditional (of verified coordinates)   ${pct(hits, verified.length)}   ${hits}/${verified.length}`,
    );
    const correctButUnqualified = correct.length - hits;
    if (correctButUnqualified > 0) {
      console.log(
        `      of which correct but too slow/straddling/untimed  ${pct(correctButUnqualified, verified.length)}`,
      );
    }
    // P(coordinate) x P(hit | verified coordinate). Sound only if the verified rows are
    // representative of the coordinate rows, which is an assumption about how they were chosen.
    const coordinateRate = withCoordinate.length / total;
    const conditional = hits / verified.length;
    const estimated = coordinateRate * conditional;
    console.log(
      `    ESTIMATED overall                      ${(estimated * 100).toFixed(1)}%   = ${pct(withCoordinate.length, total)} with a coordinate x ${pct(hits, verified.length)} of those verified`,
    );
    console.log(
      `      assumes the ${verified.length} verified rows are representative of all ${withCoordinate.length} coordinate rows`,
    );
    if (verified.length < withCoordinate.length / 4) {
      console.log(
        `      ⚠ only ${verified.length} of ${withCoordinate.length} coordinates checked — verify more before trusting this`,
      );
    }
  }

  const errors = rows.map((r) => r.errorMetres).filter(Number.isFinite);
  if (errors.length > 0) {
    console.log(
      `    positional error  p50 ${quantile(errors, 0.5)}m   p95 ${quantile(errors, 0.95)}m   (n=${errors.length})`,
    );
  }
}

summarise(records, 'ALL SITES');

// ONE FILE, SPLIT BY SITE. Each record carries its own family and variant, so a session covering
// both sites is a single export and the comparison is made here rather than across separate runs.
const byFamily = new Map();
for (const r of records) {
  const key = String(r.family ?? 'unknown');
  if (!byFamily.has(key)) byFamily.set(key, []);
  byFamily.get(key).push(r);
}
if (byFamily.size > 1) {
  for (const [family, rows] of byFamily) summarise(rows, family.toUpperCase());
}

// A sibling brand behaving differently from its family is the reason the brands were added
// separately — Hotels.com diverging from Expedia would change what the family finding means.
const byBrand = new Map();
for (const r of records) {
  const key = String(r.brand ?? 'unknown');
  if (!byBrand.has(key)) byBrand.set(key, []);
  byBrand.get(key).push(r);
}
if (byBrand.size > 1) {
  for (const [brand, rows] of byBrand) summarise(rows, `BRAND: ${brand}`);
}

const byVariant = new Map();
for (const r of records) {
  const key = String(r.variant ?? 'unknown');
  if (!byVariant.has(key)) byVariant.set(key, []);
  byVariant.get(key).push(r);
}
if (byVariant.size > 1) {
  for (const [variant, rows] of byVariant) summarise(rows, `VARIANT: ${variant}`);
}



console.log(`
NOT MEASURED BY THIS REPORT
  Tier 3 counts only whether an address STRING was present. Turning one into a coordinate needs a
  geocoder, which this harness deliberately does not call — so a tier-3 "found" is an upper bound on
  what tier 3 would really deliver, short by the geocoder's own error rate.

  Supply coverage (the second gate) is not here either: it needs the proximity endpoint, which does
  not exist yet. Run it against the transmitted points once it does.
`);
