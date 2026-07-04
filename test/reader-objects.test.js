import assert from "node:assert/strict";
import test from "node:test";

import {
  classifyBlock,
  collectReaderObjects,
  isRepeatedPeerContainer,
  isTinyRepeatedSet,
  isVisualBox,
  READER_SUBDIVIDE_ABOVE_WORDS,
} from "../src/reader-objects.js";

// --- Fake DOM harness --------------------------------------------------------
// A minimal element tree with the surface the pure helpers read (tagName,
// children, classList, getAttribute, textContent, parentElement) plus a styleOf
// getter driven by a per-element `_style`. Lets us assert §3 boundaries with no
// browser, the same way read-aloud.js is unit-tested.

const INLINE_TAGS = new Set(["SPAN", "STRONG", "EM", "CODE", "A", "B", "I", "SMALL", "MARK"]);

/**
 * @param {string} tag
 * @param {{ class?: string, text?: string, style?: object, attrs?: Record<string,string> }} [opts]
 * @param {any[]} [children]
 */
function el(tag, opts = {}, children = []) {
  const node = {
    tagName: tag.toUpperCase(),
    className: opts.class || "",
    _text: opts.text || "",
    _style: opts.style || null,
    _attrs: opts.attrs || {},
    parentElement: null,
    children: [],
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(this._attrs, name) ? this._attrs[name] : null;
    },
    get classList() {
      const tokens = (this.className || "").split(/\s+/).filter(Boolean);
      return { tokens, contains: (t) => tokens.includes(t) };
    },
    get textContent() {
      if (this.children.length === 0) return this._text;
      return this.children
        .map((c) => c.textContent)
        .filter(Boolean)
        .join(" ");
    },
  };
  for (const child of children) {
    child.parentElement = node;
    node.children.push(child);
  }
  return node;
}

function styleOf(node) {
  const base = { backgroundColor: "transparent", boxShadow: "none", borderTopStyle: "none", borderTopWidth: "0" };
  if (node._style) return { display: "block", ...base, ...node._style };
  return { display: INLINE_TAGS.has(node.tagName) ? "inline" : "block", ...base };
}

/** n words of filler text. */
function words(n) {
  return Array.from({ length: n }, () => "word").join(" ");
}

const BOX = { borderTopStyle: "solid", borderTopWidth: "1px" };

// --- isVisualBox -------------------------------------------------------------

test("isVisualBox detects a visible border", () => {
  assert.equal(isVisualBox(el("div", { style: { ...BOX } }), styleOf), true);
});

test("isVisualBox detects a box-shadow", () => {
  assert.equal(isVisualBox(el("div", { style: { boxShadow: "0 1px 4px rgba(0,0,0,.2)" } }), styleOf), true);
});

test("isVisualBox detects a background distinct from the parent", () => {
  const child = el("div", { style: { backgroundColor: "#ffffff" } });
  el("div", { style: { backgroundColor: "transparent" } }, [child]);
  assert.equal(isVisualBox(child, styleOf), true);
});

test("isVisualBox is false for a transparent, border-less layout wrapper", () => {
  assert.equal(isVisualBox(el("div", { style: { display: "flex" } }), styleOf), false);
});

// --- collectReaderObjects boundaries (report §3.5 / §3.6) --------------------

test("a whole list is ONE unit, never one per <li>", () => {
  const list = el("ul", {}, [
    el("li", { text: words(10) }),
    el("li", { text: words(10) }),
    el("li", { text: words(10) }),
  ]);
  const root = el("div", {}, [list]);
  const objects = collectReaderObjects(root, styleOf);
  assert.equal(objects.length, 1);
  assert.deepEqual(objects[0].roots, [list]);
});

test("a card (visual box) is ONE unit read whole, not per inner block", () => {
  const card = el("div", { class: "card", style: { ...BOX } }, [
    el("h3", { text: words(3) }),
    el("p", { text: words(20) }),
  ]);
  const root = el("div", {}, [card]);
  const objects = collectReaderObjects(root, styleOf);
  assert.equal(objects.length, 1);
  assert.deepEqual(objects[0].roots, [card]);
});

test("a heading rides with the body paragraph that follows it", () => {
  const h2 = el("h2", { text: words(3) });
  const p = el("p", { text: words(30) });
  const root = el("div", {}, [h2, p]);
  const objects = collectReaderObjects(root, styleOf);
  assert.equal(objects.length, 1);
  assert.deepEqual(objects[0].roots, [h2, p]);
});

test("a tiny repeated set (stat/badge strip) collapses into ONE unit", () => {
  const strip = el("div", { class: "cards", style: { display: "flex" } }, [
    el("div", { class: "card", text: words(4), style: { ...BOX } }),
    el("div", { class: "card", text: words(4), style: { ...BOX } }),
    el("div", { class: "card", text: words(4), style: { ...BOX } }),
    el("div", { class: "card", text: words(4), style: { ...BOX } }),
  ]);
  assert.equal(isTinyRepeatedSet(strip, styleOf), true);
  const objects = collectReaderObjects(el("div", {}, [strip]), styleOf);
  assert.equal(objects.length, 1);
  assert.deepEqual(objects[0].roots, [strip]);
});

test("a pill/badge row of small repeated peers is ONE object, not one per pill", () => {
  // A flex row blockifies each inline pill to display:block (as getComputedStyle
  // reports in the browser), so the pills are block-ish children sharing a class.
  const pill = (t) => el("span", { class: "pill", text: t, style: { display: "block" } });
  const pills = el("div", { class: "pills", style: { display: "flex" } }, [pill("ENGINE"), pill("UI"), pill("WIRING")]);
  assert.equal(isRepeatedPeerContainer(pills, styleOf), true);
  assert.equal(isTinyRepeatedSet(pills, styleOf), true);

  const objects = collectReaderObjects(el("div", {}, [pills]), styleOf);
  assert.equal(objects.length, 1);
  assert.deepEqual(objects[0].roots, [pills]);
});

test("a heading directly followed by a pill row merges into ONE object", () => {
  const pill = (t) => el("span", { class: "tag", text: t, style: { display: "block" } });
  const h2 = el("h2", { text: words(3) });
  const pills = el("div", { class: "pills", style: { display: "flex" } }, [pill("a"), pill("b"), pill("c")]);
  const objects = collectReaderObjects(el("div", {}, [h2, pills]), styleOf);
  assert.equal(objects.length, 1);
  assert.deepEqual(objects[0].roots, [h2, pills]);
});

test("a repeated-peer feed yields one unit PER card (box), not the wrapper", () => {
  const makeObs = () =>
    el("div", { class: "obs", style: { ...BOX } }, [
      el("div", { class: "ic", text: "🧭" }),
      el("div", { class: "body" }, [el("div", { class: "txt", text: words(40) })]),
    ]);
  const feed = el("div", { class: "feed", style: { display: "flex" } }, [makeObs(), makeObs(), makeObs()]);
  assert.equal(isRepeatedPeerContainer(feed, styleOf), true);
  assert.equal(isTinyRepeatedSet(feed, styleOf), false);

  const objects = collectReaderObjects(el("div", {}, [feed]), styleOf);
  assert.equal(objects.length, 3);
  for (const obj of objects) {
    assert.equal(obj.roots.length, 1);
    assert.equal(obj.roots[0].classList.contains("obs"), true);
  }
});

test("a huge card is subdivided into multiple units (never the whole card as one)", () => {
  const article = el("article", { class: "idea", style: { ...BOX } }, [
    el("div", { class: "topline", text: words(8) }),
    el("p", { class: "intro", text: words(40) }),
    el("div", { class: "field" }, [el("p", { text: words(150) })]),
    el("div", { class: "field" }, [el("p", { text: words(150) })]),
    el("div", { class: "field" }, [el("p", { text: words(150) })]),
  ]);
  // Sanity: over the subdivide threshold.
  assert.ok(words(8).split(" ").length + 40 + 150 * 3 > READER_SUBDIVIDE_ABOVE_WORDS);

  const objects = collectReaderObjects(el("div", {}, [article]), styleOf);
  assert.ok(objects.length >= 2, `expected subdivision, got ${objects.length}`);
  for (const obj of objects) {
    assert.equal(obj.roots.includes(article), false, "the whole article must not be a single unit");
  }
});

test("code blocks and forms are skipped; only real prose becomes a unit", () => {
  const pre = el("pre", {}, [el("code", { text: words(30) })]);
  const form = el("form", {}, [el("input", { attrs: { type: "text" } }), el("label", { text: "Name" })]);
  const p = el("p", { text: words(30) });
  const objects = collectReaderObjects(el("div", {}, [pre, form, p]), styleOf);
  assert.equal(objects.length, 1);
  assert.deepEqual(objects[0].roots, [p]);
});

test("data-lavish-ui and svg subtrees are excluded from detection", () => {
  const overlay = el("div", { attrs: { "data-lavish-ui": "reader" }, text: words(50) });
  const svg = el("svg", {}, [el("text", { text: "sparkline label" })]);
  const p = el("p", { text: words(30) });
  const objects = collectReaderObjects(el("div", {}, [overlay, svg, p]), styleOf);
  assert.equal(objects.length, 1);
  assert.deepEqual(objects[0].roots, [p]);
});

test("an object stays detected after its text is wrapped in .lavish-read-word spans", () => {
  // Playing an object tokenizes its text into runtime .lavish-read-word spans. That
  // wrapping must be transparent to detection: the object keeps its word count and
  // identity so a re-scan produces the SAME object set (never dropping the played
  // object or reshuffling the objects after it, which would break downstream hover).
  const before = el("section", {}, [el("h2", { text: words(3) }), el("p", { text: words(30) })]);
  const objsBefore = collectReaderObjects(before, styleOf);

  const wrap = (n) => Array.from({ length: n }, () => el("span", { class: "lavish-read-word", text: "word" }));
  const after = el("section", {}, [el("h2", {}, wrap(3)), el("p", {}, wrap(30))]);
  const objsAfter = collectReaderObjects(after, styleOf);

  assert.equal(objsAfter.length, objsBefore.length, "same number of objects after tokenization");
  assert.equal(objsAfter[0].words, objsBefore[0].words, "word count preserved through wrapping");
  assert.ok(objsAfter[0].words > 0);
});

test("downstream objects survive when an upstream object is tokenized", () => {
  const plainDoc = () =>
    el("div", {}, [
      el("p", { text: words(30) }), // upstream object
      el("div", { class: "card", style: { ...BOX } }, [el("p", { text: words(20) })]), // downstream card
      el("ul", {}, [el("li", { text: words(10) }), el("li", { text: words(10) })]), // downstream list
    ]);
  const objsBefore = collectReaderObjects(plainDoc(), styleOf);

  // Simulate the upstream <p> having been played (its words wrapped in spans).
  const tokenized = el("div", {}, [
    el(
      "p",
      {},
      Array.from({ length: 30 }, () => el("span", { class: "lavish-read-word", text: "word" })),
    ),
    el("div", { class: "card", style: { ...BOX } }, [el("p", { text: words(20) })]),
    el("ul", {}, [el("li", { text: words(10) }), el("li", { text: words(10) })]),
  ]);
  const objsAfter = collectReaderObjects(tokenized, styleOf);

  assert.equal(objsAfter.length, objsBefore.length, "downstream card + list still detected after upstream play");
});

test("classifyBlock: interactive controls and hidden nodes are SKIP", () => {
  assert.equal(classifyBlock(el("button", { text: "Go" }), styleOf), "SKIP");
  assert.equal(classifyBlock(el("div", { text: words(10), attrs: { "aria-hidden": "true" } }), styleOf), "SKIP");
  assert.equal(classifyBlock(el("div", { text: words(10), style: { display: "none" } }), styleOf), "SKIP");
});

test("classifyBlock: a lone paragraph is a UNIT; a layout wrapper is a CONTAINER", () => {
  assert.equal(classifyBlock(el("p", { text: words(20) }), styleOf), "UNIT");
  const wrapper = el("div", { class: "wrap", style: { display: "flex" } }, [
    el("p", { text: words(20) }),
    el("p", { text: words(20) }),
  ]);
  assert.equal(classifyBlock(wrapper, styleOf), "CONTAINER");
});
