// The "how long until this page is readable" timer, when the site changes the URL before the listing. (#4)
//
// Runs the real content.js on a clock this file moves by hand.

import { test } from 'node:test';
import assert from 'node:assert/strict';

const found = (lat) => ({ status: 'found', lat, lon: 2 });
const NOTHING = { status: 'not_found' };

async function open(first, { tools = true } = {}) {
  let now = 0;
  const timers = [];
  const page = { reading: first, address: false };
  const listeners = {};
  let answer = null;
  let reads = 0;
  let changed = null;
  globalThis.__extract = () => (reads += 1, {
    timing: { totalMs: 1 },
    result: page.reading,
    tiers: { tier1: NOTHING, tier2: NOTHING, tier3: page.address ? { status: 'found_address' } : NOTHING },
  });
  const real = { setTimeout: globalThis.setTimeout, setInterval: globalThis.setInterval, performance: globalThis.performance };
  Object.defineProperty(globalThis, 'performance', {
    configurable: true,
    writable: true,
    value: { now: () => now, getEntriesByType: () => [{ domContentLoadedEventEnd: 0 }] },
  });
  globalThis.setTimeout = (fn, ms) => timers.push({ at: now + ms, fn });
  globalThis.setInterval = () => 0;
  globalThis.addEventListener = (type, fn) => { listeners[type] = fn; };
  globalThis.location = { href: 'a', hostname: 'h' };
  const stub = 'data:text/javascript,export const runExtraction = () => globalThis.__extract();';
  globalThis.chrome = {
    runtime: { id: 'x', getURL: (path) => (path === 'lib/prefs.js' ? new URL('../src/lib/prefs.js', import.meta.url).href : stub), onMessage: { addListener: (fn) => { answer = fn; } } },
    storage: {
      local: { get: async (key) => (tools ? { [key]: { devMode: true } } : {}) },
      onChanged: { addListener: (fn) => { changed = fn; } },
    },
  };
  globalThis.document = {};
  const flush = () => new Promise((resolve) => real.setTimeout(resolve, 5));
  await import(`../src/content.js?${Math.random()}`);
  await flush();
  return {
    page,
    async wait(ms) {
      const end = now + ms;
      for (;;) {
        timers.sort((a, b) => a.at - b.at);
        if (timers.length === 0 || timers[0].at > end) break;
        const next = timers.shift();
        now = next.at;
        next.fn();
        await flush();
      }
      now = end;
    },
    reads: () => reads,
    async setTools(devMode) {
      changed({ 'ftnss.prefs': { newValue: { devMode } } }, 'local');
      await flush();
    },
    async go(url) {
      globalThis.location.href = url;
      listeners.popstate?.();
      await flush();
    },
    ask() {
      let reply;
      answer({ type: 'FTNSS_READ' }, { id: 'x' }, (r) => { reply = r; });
      return reply;
    },
    timing() {
      return this.ask().timing;
    },
    close() {
      globalThis.setTimeout = real.setTimeout;
      globalThis.setInterval = real.setInterval;
      Object.defineProperty(globalThis, 'performance', { configurable: true, writable: true, value: real.performance });
    },
  };
}

test('the old listing’s coordinate does not stop the new page’s timer', async () => {
  const tab = await open(found(1));
  try {
    assert.equal(tab.timing().readingReadyMs, 0);
    await tab.wait(10_000);
    await tab.go('b'); // the listing on screen is still the old one
    assert.equal(tab.timing().readingReadyMs, null);
    await tab.wait(600);
    tab.page.reading = found(9);
    await tab.wait(400);
    assert.equal(tab.timing().readingReadyMs, 750); // the first look after the swap
    assert.equal(tab.timing().probeDelayMs, 250);
  } finally {
    tab.close();
  }
});

test('two quick navigations still remember the listing on screen', async () => {
  const tab = await open(found(1));
  try {
    await tab.go('b');
    await tab.go('c');
    assert.equal(tab.timing().readingReadyMs, null);
  } finally {
    tab.close();
  }
});

test('a listing at the same point is unmeasured, never fast', async () => {
  const tab = await open(found(1));
  try {
    await tab.go('b');
    await tab.wait(6000);
    assert.equal(tab.timing().readingReadyMs, null);
  } finally {
    tab.close();
  }
});

test('the old address does not count as the new page’s address', async () => {
  const tab = await open(NOTHING);
  try {
    tab.page.address = true;
    await tab.wait(250);
    assert.equal(tab.timing().addressReadyMs, 250);
    await tab.go('b');
    assert.equal(tab.timing().addressReadyMs, null);
    tab.page.address = false;
    await tab.wait(250);
    tab.page.address = true;
    await tab.wait(250);
    assert.equal(tab.timing().addressReadyMs, 500);
  } finally {
    tab.close();
  }
});

test('an address shown beside the old coordinate does not count either', async () => {
  const tab = await open(NOTHING);
  try {
    tab.page.address = true;
    tab.page.reading = found(1);
    await tab.wait(250); // coordinate and address on the same look, which ends the timer
    await tab.go('b');
    assert.equal(tab.timing().addressReadyMs, null);
  } finally {
    tab.close();
  }
});

test('a coordinate that came after the timer gave up is still the old page’s', async () => {
  const tab = await open(NOTHING);
  try {
    await tab.wait(6000);
    tab.page.reading = found(1);
    tab.timing(); // the popup reads it
    await tab.go('b');
    assert.equal(tab.timing().readingReadyMs, null);
  } finally {
    tab.close();
  }
});

test('nothing is read until the panel asks, unless the measurement tools are on', async () => {
  const tab = await open(found(1), { tools: false });
  try {
    await tab.wait(6000);
    await tab.go('b');
    await tab.wait(6000);
    assert.equal(tab.reads(), 0);
    assert.equal(tab.timing().readingReadyMs, null);
    assert.equal(tab.reads(), 1);

    await tab.setTools(true); // this page was not timed; the next one is
    assert.equal(tab.timing().readingReadyMs, null);
    tab.page.reading = found(9);
    await tab.go('c');
    assert.equal(tab.timing().readingReadyMs, 0);
  } finally {
    tab.close();
  }
});

test('switching the tools off stops the reading on a page that is already open', async () => {
  const tab = await open(NOTHING);
  try {
    await tab.wait(250);
    await tab.setTools(false);
    const before = tab.reads();
    await tab.wait(6000);
    await tab.go('b');
    await tab.wait(6000);
    assert.equal(tab.reads(), before);
    assert.equal(tab.ask().provisional, false, 'nothing is being timed, so nothing is still settling');
    await tab.setTools(true); // and on again, without a second set of listeners
    tab.page.reading = found(9);
    await tab.go('c');
    assert.equal(tab.timing().readingReadyMs, 0);
  } finally {
    tab.close();
  }
});

test('switched on over an open listing, that listing is not taken for the next one', async () => {
  const tab = await open(found(1), { tools: false });
  try {
    await tab.setTools(true);
    await tab.go('b'); // the old listing is still on screen
    assert.equal(tab.timing().readingReadyMs, null);
  } finally {
    tab.close();
  }
});
