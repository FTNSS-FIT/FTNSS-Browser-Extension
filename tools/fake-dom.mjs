// A four-method stand-in for Document, so the extractors can be tested without pulling in a DOM
// library. That is not minimalism for its own sake: a runtime dependency in this repo is a review
// finding, and a dev dependency in an extension project is still one more thing whose source nobody
// reads. The extractors only ever call querySelectorAll, textContent and getAttribute.

export function fakeDocument(selectorMap) {
  return {
    querySelectorAll(selector) {
      return selectorMap[selector] ?? [];
    },
    // Kept though tier 1 no longer uses it — tier 3 and future readers may, and a stand-in that
    // answers one query shape and not the other is a trap.
    querySelector(selector) {
      return (selectorMap[selector] ?? [])[0] ?? null;
    },
  };
}

export function scriptNode(text) {
  return { textContent: text };
}

export function attrNode(attrs) {
  return { getAttribute: (name) => (name in attrs ? attrs[name] : null) };
}

export function textNode(text) {
  return { textContent: text };
}

/**
 * An element tree, so tier 3's block-boundary handling can be exercised.
 *
 * `textNode` above is a stand-in with no children — fine for "what does this element say", useless
 * for "where did the page put a boundary", which is what corroboration turns on.
 */
export function elementNode(tagName, children) {
  return {
    tagName,
    childNodes: children.map((child) =>
      typeof child === 'string' ? { nodeType: 3, nodeValue: child } : child,
    ),
  };
}

/** A page that also has a title, and headings, which tier 1 compares listing names with. */
export function namedDocument({ title = '', headings = [] }, ...blocks) {
  return {
    title,
    ...fakeDocument({
      'script[type="application/ld+json"]': blocks.map((block) => scriptNode(JSON.stringify(block))),
      h1: headings.map(textNode),
    }),
  };
}

/** Tier 1 asks for the blocks, and for headings only when a coordinate's owner is in doubt. */
export function ldJsonDocument(...blocks) {
  return fakeDocument({ 'script[type="application/ld+json"]': blocks.map(scriptNode) });
}

/** Tier 2 only ever asks for one selector. */
export function linkDocument(...urls) {
  return fakeDocument({
    'a[href], img[src], iframe[src]': urls.map((u) => attrNode({ href: u })),
  });
}
