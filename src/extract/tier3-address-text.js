// Tier 3 — the address as printed on screen. Last resort, and genuinely fragile: this is the tier
// that reads layout, and layout is what sites redesign.
//
// It yields an address STRING and stops there. Turning that into a coordinate needs a geocoder,
// which is a network call, and this harness makes none — so phase 1 can measure how often an
// address is *present*, but not how often geocoding gets it right. That gap is stated in the report
// rather than papered over; see docs/PHASE-1-MEASUREMENT.md.
//
// SECURITY: page text is attacker-controlled. It is only ever read, length-capped, and stored
// locally. It is never rendered as markup and never sent anywhere.

import { foundAddress, notFound } from './result.js';
import { textCorroboratesAddress } from './address-components.js';

const MAX_ADDRESS_CHARS = 300;
/** Nodes examined across ALL selectors. A page controls how many elements match ours. */
const MAX_NODES = 200;
/** Characters read from one node before we stop. See boundedText. */
const MAX_READ_CHARS = 2000;

/**
 * Ordered by how much the page is telling us it is an address. Microdata and the `address` element
 * are explicit claims; the class-name selectors are guesses and are last.
 */
/**
 * Selectors where the PAGE is asserting "this is an address", as opposed to us guessing from a
 * class name. Only these may contradict tier 1 — see index.js.
 */
export const EXPLICIT_ADDRESS_SOURCES = new Set([
  'text [itemprop="address"]',
  'text [itemtype*="PostalAddress"]',
  // `<address>` is NOT here. The HTML element means contact information for the nearest article or
  // document — a support phone number, an email, a byline — and "Support 24/7: +1 212 555 0100"
  // passes the digit-and-length shape test. It is a fine LAST-RESORT source for an address; it is
  // not a strong enough claim to contradict one the site published in its structured data, which
  // is all this set governs. (Codex, PR #10.)
]);

const SELECTORS = [
  '[itemprop="address"]',
  '[itemtype*="PostalAddress"]',
  'address',
  '[data-testid*="address" i]',
  '[class*="address" i]',
];

/**
 * Read at most MAX_READ_CHARS from a node, walking its text nodes rather than taking `textContent`.
 *
 * `textContent` materialises the ENTIRE subtree before any cap can apply, so a page could hand us a
 * megabyte-sized matching element and make us build and normalise the whole string — and because
 * readiness probes re-run extraction every 250ms, it would do so repeatedly, blocking the page and
 * the popup with it. Walking and stopping early bounds the work rather than bounding the result.
 * (Codex review round 24, PR #1.)
 */
/**
 * Elements whose boundaries are real boundaries in the rendered text.
 *
 * BLOCK-LEVEL ONLY, and the distinction is the whole point. Sites mark addresses up as a run of
 * inline spans — one per component — constantly, so treating every element boundary as a separator
 * would split "1 Oak St" from "Lisbon" and refuse the ordinary case. A block boundary is where the
 * page itself decided one thing ended and another began.
 *
 * A tag list rather than computed styles: `getComputedStyle` is expensive and this runs on every
 * readiness probe, four times a second.
 */
const BLOCK_TAGS = new Set([
  'ADDRESS', 'ARTICLE', 'ASIDE', 'BR', 'DD', 'DIV', 'DL', 'DT', 'FIGURE', 'FOOTER', 'FORM',
  'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'HR', 'LI', 'MAIN', 'NAV', 'OL', 'P', 'SECTION',
  'TABLE', 'TD', 'TH', 'TR', 'UL',
]);

/** Marks the end of a block element during the traversal below. Never part of the output. */
const BLOCK_END = Symbol('block end');

function boundedText(node) {
  let out = '';
  const stack = [node];
  let visited = 0;
  while (stack.length > 0 && out.length < MAX_READ_CHARS && visited < 400) {
    const current = stack.pop();
    visited += 1;
    if (current == null) continue;
    if (current.nodeType === 3) {
      out += current.nodeValue ?? '';
      continue;
    }
    // MARK THE BOUNDARY. Text nodes were concatenated with nothing between them, so
    // `<div>1 Oak St, Porto</div><div>Lisbon</div>` arrived as one unbroken run — and the
    // segmentation added in round 15 had nothing to segment on. It was reading a string that had
    // already had every structural boundary erased from it, which is a fix that cannot work rather
    // than a fix that works badly. (Codex, PR #10.)
    // A SENTINEL, not a node: the stack is LIFO, so pushing this before the children makes it pop
    // AFTER them, closing the block.
    if (current === BLOCK_END) {
      out += '\n';
      continue;
    }
    if (BLOCK_TAGS.has(current.tagName)) out += '\n';

    const children = current.childNodes;
    if (children == null) {
      // A stand-in node in tests, or an element with no child list — fall back to its own text,
      // still capped.
      out += (current.textContent ?? '').slice(0, MAX_READ_CHARS);
      continue;
    }
    // OPENING A BLOCK IS NOT ENOUGH. A block followed by an inline sibling — "1 Oak St, Porto" in a
    // div, then "popular destinations Lisbon" in a span beside it — produced one segment, because
    // nothing marked where the block ENDED. (Codex, PR #10.)
    if (BLOCK_TAGS.has(current.tagName)) stack.push(BLOCK_END);
    for (let i = children.length - 1; i >= 0; i -= 1) stack.push(children[i]);
  }
  return out.slice(0, MAX_READ_CHARS);
}

function cleanText(node) {
  // Newlines SURVIVE, everything else collapses. They are the block boundaries marked above, and
  // corroboration needs them; a blanket `\s+ -> ' '` is what erased them.
  return boundedText(node)
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ *\n+ */g, '\n')
    .trim()
    .slice(0, MAX_ADDRESS_CHARS);
}

/**
 * An address needs a digit and enough length to be more than a label. "Address" and "Show address"
 * both match a class-name selector and neither is an address.
 */
function looksLikeAddress(text) {
  return text.length >= 8 && /\d/.test(text) && /\p{L}/u.test(text);
}

/**
 * @param {Document} doc
 */
export function extractFromAddressText(doc) {
  let visited = 0;
  for (const selector of SELECTORS) {
    let nodes;
    try {
      nodes = doc.querySelectorAll(selector);
    } catch {
      continue; // a selector this file got wrong must not take the whole tier down
    }
    for (const node of nodes) {
      // Bounded across ALL selectors, not per selector: a page chooses how many elements match, and
      // an unbounded loop is work it can commission for free — repeatedly, since readiness probes
      // re-run this every 250ms.
      if (visited >= MAX_NODES) return notFound('too many candidate elements to examine');
      visited += 1;
      const text = cleanText(node);
      if (looksLikeAddress(text)) {
        return foundAddress({ address: text, source: `text ${selector}` });
      }
    }
  }
  return notFound('no address-shaped text found');
}

/** Letters and digits only, so spacing and punctuation do not make one address two. */
const textKey = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * How many addresses the page shows, and whether they agree with its structured data. COUNTS ONLY.
 *
 * `extractFromAddressText` stops at the first, and whether that is the right one is an open question
 * (docs/PHASE-1-FINDINGS.md, "Still open"). This looks at all of them. It is separate because it is
 * more work, and the readiness timer re-runs the extractors four times a second.
 *
 * @param {Document} doc
 * @param {object|null} structured  the address values tier 1 read, or null when it has none to compare
 */
export function addressTextCensus(doc, structured) {
  const seen = new Set();
  const shown = [];
  let visited = 0;
  for (const selector of SELECTORS) {
    for (const node of doc.querySelectorAll(selector)) {
      if (visited >= MAX_NODES) break;
      visited += 1;
      if (seen.has(node)) continue; // one element can match several selectors
      seen.add(node);
      const text = cleanText(node);
      if (looksLikeAddress(text)) shown.push({ node, text });
    }
  }
  // Only the innermost: a wrapper around an address is the same address again.
  const inner = shown.filter((a) => !shown.some((b) => b !== a && a.node.contains?.(b.node)));
  // The one the reader would have used is the first in SELECTOR order, wrapper or not.
  // Without a street there is nothing to compare: a postcode alone covers a neighborhood in the US.
  const comparable = Boolean(structured?.street);
  return {
    addressesShown: inner.length,
    addressesDistinct: new Set(inner.map((a) => textKey(a.text))).size,
    addressesMatching: comparable
      ? inner.filter((a) => textCorroboratesAddress(structured, a.text)).length
      : null,
    firstMatches: comparable && shown.length > 0
      ? textCorroboratesAddress(structured, shown[0].text)
      : null,
  };
}
