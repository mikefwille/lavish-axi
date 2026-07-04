// Reader-mode object detection — pure, DOM-injectable helpers that decide which
// block-level "listen for a bit" text objects get a play button. Mirrors the
// read-aloud.js / mermaid-node.js contract: `createSdkJs` serializes each export
// into the SDK by `.toString()`, so a helper may reference only its own arguments,
// browser globals, or its sibling exports here — never close over module scope.
//
// The classification is intentionally kept off the concrete DOM API: every helper
// takes a `styleOf(el)` computed-style getter and reads only a small element
// surface (`tagName`, `children`, `classList`, `getAttribute`, `textContent`,
// `parentElement`). That makes the whole algorithm unit-testable against a fake
// element tree with no browser — the same way read-aloud.js is tested — while the
// SDK passes real elements and `getComputedStyle`.
//
// The design (target-band merge/subdivide, stop-at-first-UNIT, visual-box +
// repeated-peer + heading-led segmentation) is specified in the reader-mode design
// report (data/reader-mode-algo-a1/report.md §2–§3).

// Everything lives inside one self-contained factory so `createSdkJs` can serialize
// the whole detector into the artifact SDK with a single `.toString()` — the same
// way `createArtifactSdk` itself is serialized. That keeps the module's private
// helpers and const Sets (which the export-only serializer used for read-aloud.js /
// mermaid-node.js could not carry) in scope in the browser. The named exports below
// are produced from one factory instance so the pure unit tests keep importing them.
export function createReaderObjectDetection() {
  // --- Granularity band (report §2) -------------------------------------------

  /** Below this a unit is a fragment → merge it with a neighbor. */
  const READER_TARGET_MIN_WORDS = 25;
  /** A comfortable "listen for a bit" (~60–90s of audio). */
  const READER_TARGET_MAX_WORDS = 250;
  /** Above this a single group is too long → subdivide into its blocks. */
  const READER_SUBDIVIDE_ABOVE_WORDS = 400;
  /** Repeated peers each under this collapse into one merged unit (badge/stat rows). */
  const READER_TINY_PEER_WORDS = 12;
  /** ElevenLabs per-request ceiling — the only place intra-block splitting is forced. */
  const READER_HARD_MAX_CHARS = 10000;

  // --- Element vocabulary (report §3.1) ---------------------------------------

  const BLOCK_TAGS = new Set([
    "P",
    "H1",
    "H2",
    "H3",
    "H4",
    "H5",
    "H6",
    "LI",
    "DT",
    "DD",
    "BLOCKQUOTE",
    "PRE",
    "TABLE",
    "THEAD",
    "TBODY",
    "TR",
    "TD",
    "TH",
    "SECTION",
    "ARTICLE",
    "HEADER",
    "FOOTER",
    "FIGURE",
    "FIGCAPTION",
    "DL",
    "UL",
    "OL",
    "DIV",
    "DETAILS",
    "MAIN",
    "ASIDE",
    "NAV",
  ]);

  const BLOCK_DISPLAYS = new Set([
    "block",
    "flex",
    "grid",
    "list-item",
    "flow-root",
    "table",
    "table-row",
    "table-cell",
    "table-header-group",
    "table-row-group",
    "table-footer-group",
  ]);

  const SEMANTIC_GROUP_TAGS = new Set(["UL", "OL", "DL", "BLOCKQUOTE", "TABLE", "FIGURE"]);

  // Never a unit, never contribute read text (report §3.2).
  const SKIP_TAGS = new Set([
    "SCRIPT",
    "STYLE",
    "NOSCRIPT",
    "TEMPLATE",
    "SVG",
    "CANVAS",
    "AUDIO",
    "VIDEO",
    "IFRAME",
    "OBJECT",
    "EMBED",
    "MAP",
    "IMG",
    "FORM",
  ]);

  const INTERACTIVE_TAGS = new Set(["BUTTON", "INPUT", "SELECT", "TEXTAREA", "OPTION", "LABEL", "SUMMARY"]);

  function tagOf(el) {
    return String((el && el.tagName) || "").toUpperCase();
  }

  function attr(el, name) {
    return el && el.getAttribute ? el.getAttribute(name) : null;
  }

  function classTokens(el) {
    if (!el) return [];
    if (el.classList && Array.isArray(el.classList.tokens)) return el.classList.tokens;
    const raw = (el.className && typeof el.className === "string" ? el.className : "") || "";
    return raw.split(/\s+/).filter(Boolean);
  }

  function elementChildren(el) {
    return el && el.children ? Array.from(el.children) : [];
  }

  function normalize(text) {
    return String(text == null ? "" : text)
      .replace(/\s+/g, " ")
      .trim();
  }

  function wordCount(text) {
    const t = normalize(text);
    return t ? t.split(" ").length : 0;
  }

  function isHeading(el) {
    return /^H[1-6]$/.test(tagOf(el));
  }

  // --- Exclusions (report §3.2) -----------------------------------------------

  function isReaderExcluded(el, styleOf, opts = {}) {
    if (!el || !el.tagName) return true;
    const tag = tagOf(el);
    if (SKIP_TAGS.has(tag)) return true;
    if (INTERACTIVE_TAGS.has(tag)) return true;
    if (tag === "PRE" && !opts.readCode) return true;
    const editable = attr(el, "contenteditable");
    if (editable != null && editable !== "false") return true;
    if (attr(el, "data-lavish-action") != null) return true;
    if (attr(el, "data-lavish-ui") != null) return true;
    // NOTE: `.lavish-read-word` spans are deliberately NOT excluded. They wrap the
    // object's own real article text at runtime (once it has been played), so their
    // text must keep counting toward the object's word total — otherwise a played
    // object drops to 0 words and detection reshuffles it (and can shift the
    // segmentation of objects after it) on the next re-scan, breaking downstream
    // hover. Being inline, a word span is never itself a unit, so counting its text
    // is the only effect. The DOM tokenizer skips them separately to avoid re-wrapping.
    if (attr(el, "aria-hidden") === "true") return true;
    if (attr(el, "hidden") != null) return true;
    const style = (styleOf && styleOf(el)) || {};
    if (style.display === "none" || style.visibility === "hidden") return true;
    return false;
  }

  // Concatenated readable text of an element's subtree, skipping excluded descendants
  // (svg sparklines, code blocks, interactive controls, decorative chrome).
  function readerText(el, styleOf, opts = {}) {
    if (isReaderExcluded(el, styleOf, opts)) return "";
    const children = elementChildren(el);
    if (children.length === 0) return normalize(el && el.textContent);
    return children
      .map((child) => readerText(child, styleOf, opts))
      .filter(Boolean)
      .join(" ");
  }

  function readerWordCount(el, styleOf, opts) {
    return wordCount(readerText(el, styleOf, opts));
  }

  // --- Structural predicates (report §3.1) ------------------------------------

  function isBlockish(el, styleOf) {
    if (!el || !el.tagName) return false;
    const display = ((styleOf && styleOf(el)) || {}).display;
    if (display && BLOCK_DISPLAYS.has(display)) return true;
    if (display && display.startsWith("inline")) return false;
    return BLOCK_TAGS.has(tagOf(el));
  }

  function blockishChildren(el, styleOf, opts) {
    return elementChildren(el).filter((child) => isBlockish(child, styleOf) && !isReaderExcluded(child, styleOf, opts));
  }

  function isLeafBlock(el, styleOf) {
    return elementChildren(el).every((child) => !isBlockish(child, styleOf));
  }

  function borderVisible(style) {
    for (const side of ["Top", "Right", "Bottom", "Left"]) {
      const s = style[`border${side}Style`];
      const w = Number.parseFloat(style[`border${side}Width`] || "0");
      if (s && s !== "none" && s !== "hidden" && w > 0) return true;
    }
    const s = style.borderStyle;
    return !!(s && s !== "none" && s !== "hidden" && Number.parseFloat(style.borderWidth || "0") > 0);
  }

  function backgroundVisible(style) {
    const bg = style.backgroundColor;
    const hasColor = !!(bg && bg !== "transparent" && bg !== "rgba(0, 0, 0, 0)");
    const hasImage = !!(style.backgroundImage && style.backgroundImage !== "none");
    return { hasColor, hasImage };
  }

  // A block that paints its own boundary distinct from its parent — the single most
  // useful cue separating cards/callouts from transparent layout wrappers (§3.1).
  function isVisualBox(el, styleOf) {
    if (!isBlockish(el, styleOf)) return false;
    const style = (styleOf && styleOf(el)) || {};
    if (borderVisible(style)) return true;
    if (style.boxShadow && style.boxShadow !== "none") return true;
    const { hasColor, hasImage } = backgroundVisible(style);
    if (hasImage) return true;
    if (!hasColor) return false;
    const parent = el.parentElement;
    const parentBg = parent ? ((styleOf && styleOf(parent)) || {}).backgroundColor : undefined;
    return style.backgroundColor !== parentBg;
  }

  function isSemanticGroup(el) {
    return SEMANTIC_GROUP_TAGS.has(tagOf(el));
  }

  // Structural "item" tags whose mere repetition (same tag ≥2) signals parallel
  // peers. A generic <div>/<span> does NOT — those are only parallel when they share
  // a class token — otherwise every layout wrapper of two divs looks like a grid.
  const ITEM_TAGS = new Set(["ARTICLE", "SECTION", "LI", "TR"]);

  // A child is "peer-like" (a candidate parallel unit) if it's a card, a structural
  // item, or a classed non-prose element — including a classed inline badge/chip/pill
  // (a <span>/<a>/<code> that a flex/grid row blockifies to display:block), but NOT a
  // bare <p> of flowing prose. Recognizing blockified inline badges is what lets a
  // pill/badge row collapse into one object instead of one object per pill (§3.3).
  function isPeerLike(el, styleOf) {
    if (isVisualBox(el, styleOf)) return true;
    if (ITEM_TAGS.has(tagOf(el))) return true;
    return classTokens(el).length > 0 && tagOf(el) !== "P";
  }

  // The ≥2 structurally-parallel, non-empty peers of a container, or [] if it isn't a
  // repeated-peer container. Parallel = ≥2 share an item tag or a class token. A card
  // grid, a feed, a section of articles, a pill/badge row. The threshold is one word
  // (not two) so a row of single-word badges still registers as a peer set and gets
  // collapsed into one tiny-repeated unit. Semantic groups (ul/ol/dl/table) are
  // handled as whole units instead (§3.3), so they are never repeated-peer.
  function repeatedPeers(el, styleOf, opts) {
    if (isSemanticGroup(el)) return [];
    const peers = blockishChildren(el, styleOf, opts).filter(
      (child) => isPeerLike(child, styleOf) && readerWordCount(child, styleOf, opts) >= 1,
    );
    if (peers.length < 2) return [];

    const byItemTag = new Map();
    const byClass = new Map();
    for (const peer of peers) {
      if (ITEM_TAGS.has(tagOf(peer))) byItemTag.set(tagOf(peer), (byItemTag.get(tagOf(peer)) || 0) + 1);
      for (const token of classTokens(peer)) byClass.set(token, (byClass.get(token) || 0) + 1);
    }
    const parallel =
      [...byItemTag.values()].some((count) => count >= 2) || [...byClass.values()].some((count) => count >= 2);
    return parallel ? peers : [];
  }

  function isRepeatedPeerContainer(el, styleOf, opts = {}) {
    return repeatedPeers(el, styleOf, opts).length > 0;
  }

  // A repeated-peer container whose peers are each tiny (badge/stat rows) — collapse
  // into ONE unit reading all peers, rather than a button per micro-card (§3.3).
  function isTinyRepeatedSet(el, styleOf, opts = {}) {
    const peers = repeatedPeers(el, styleOf, opts);
    return peers.length > 0 && peers.every((child) => readerWordCount(child, styleOf, opts) < READER_TINY_PEER_WORDS);
  }

  // --- Classification (report §3.3) -------------------------------------------

  /** @returns {"SKIP" | "UNIT" | "CONTAINER"} */
  function classifyBlock(el, styleOf, opts = {}) {
    if (isReaderExcluded(el, styleOf, opts)) return "SKIP";

    if (isRepeatedPeerContainer(el, styleOf, opts)) {
      return isTinyRepeatedSet(el, styleOf, opts) ? "UNIT" : "CONTAINER";
    }

    const words = readerWordCount(el, styleOf, opts);
    if (isVisualBox(el, styleOf) && words <= READER_SUBDIVIDE_ABOVE_WORDS) return "UNIT";
    if (isSemanticGroup(el) && words <= READER_SUBDIVIDE_ABOVE_WORDS) return "UNIT";
    if (isLeafBlock(el, styleOf) && words > 0) return "UNIT";

    return "CONTAINER";
  }

  // A UNIT that behaves as a self-contained "box" in flow segmentation — a card or a
  // collapsed tiny-repeated set. These merge with a preceding lone heading or stand
  // alone; semantic groups (a whole list) and leaf blocks flow into the group.
  function isBoxUnit(el, styleOf, opts) {
    return isVisualBox(el, styleOf) || isTinyRepeatedSet(el, styleOf, opts);
  }

  // --- Collection: top-down walk + heading-led flow segmentation (report §3.3–3.4)

  /**
   * Collect ordered playable objects under `root`. Each object is one or more block
   * roots read as a single utterance. Pure: pass a `styleOf` computed-style getter.
   * @returns {{ id: string, roots: any[], words: number }[]}
   */
  function collectReaderObjects(root, styleOf, opts = {}) {
    const options = { readCode: false, ...opts };
    /** @type {{ id: string, roots: any[], words: number }[]} */
    const objects = [];
    let counter = 0;

    const emit = (roots) => {
      const kept = roots.filter(Boolean);
      if (!kept.length) return;
      const words = kept.reduce((sum, node) => sum + readerWordCount(node, styleOf, options), 0);
      if (words <= 0) return;
      objects.push({ id: `robj-${counter++}`, roots: kept, words });
    };

    walkContainer(root, styleOf, options, emit);
    return objects;
  }

  function groupHasBody(group) {
    return group.some((block) => !isHeading(block));
  }

  function groupWords(group, styleOf, opts) {
    return group.reduce((sum, block) => sum + readerWordCount(block, styleOf, opts), 0);
  }

  function walkContainer(container, styleOf, opts, emit) {
    /** @type {any[]} */
    let group = [];

    const flushGroup = () => {
      if (!group.length) return;
      if (!groupHasBody(group)) {
        // Heading-only group with no body — merged forward already failed; drop it
        // rather than emit a headline-only unit (report §3.4 below-band merge).
        group = [];
        return;
      }
      if (groupWords(group, styleOf, opts) > READER_SUBDIVIDE_ABOVE_WORDS) {
        // Too long → each block becomes its own unit (lists/tables stay whole).
        for (const block of group) emit([block]);
      } else {
        emit(group);
      }
      group = [];
    };

    for (const child of blockishChildren(container, styleOf, opts)) {
      const kind = classifyBlock(child, styleOf, opts);
      if (kind === "SKIP") continue;

      if (isHeading(child)) {
        if (groupHasBody(group)) flushGroup();
        group.push(child);
        continue;
      }

      if (kind === "CONTAINER") {
        // A lone heading directly before a card grid is a legitimate section marker.
        if (group.length && !groupHasBody(group) && isRepeatedPeerContainer(child, styleOf, opts)) {
          emit(group);
          group = [];
        } else {
          flushGroup();
        }
        walkContainer(child, styleOf, opts, emit);
        continue;
      }

      // kind === "UNIT"
      if (isBoxUnit(child, styleOf, opts)) {
        if (group.length && !groupHasBody(group)) {
          group.push(child); // heading + a single following box → one unit
          flushGroup();
        } else {
          flushGroup();
          emit([child]);
        }
      } else {
        group.push(child); // <p>, a whole list, a small block → flows into the group
        if (!isHeading(child) && groupWords(group, styleOf, opts) >= READER_TARGET_MAX_WORDS) {
          flushGroup();
        }
      }
    }

    flushGroup();
  }

  return {
    READER_TARGET_MIN_WORDS,
    READER_TARGET_MAX_WORDS,
    READER_SUBDIVIDE_ABOVE_WORDS,
    READER_TINY_PEER_WORDS,
    READER_HARD_MAX_CHARS,
    isReaderExcluded,
    readerText,
    isBlockish,
    isLeafBlock,
    isVisualBox,
    isSemanticGroup,
    isRepeatedPeerContainer,
    isTinyRepeatedSet,
    classifyBlock,
    collectReaderObjects,
  };
}

const readerDetection = createReaderObjectDetection();
export const READER_TARGET_MIN_WORDS = readerDetection.READER_TARGET_MIN_WORDS;
export const READER_TARGET_MAX_WORDS = readerDetection.READER_TARGET_MAX_WORDS;
export const READER_SUBDIVIDE_ABOVE_WORDS = readerDetection.READER_SUBDIVIDE_ABOVE_WORDS;
export const READER_TINY_PEER_WORDS = readerDetection.READER_TINY_PEER_WORDS;
export const READER_HARD_MAX_CHARS = readerDetection.READER_HARD_MAX_CHARS;
export const isReaderExcluded = readerDetection.isReaderExcluded;
export const readerText = readerDetection.readerText;
export const isBlockish = readerDetection.isBlockish;
export const isLeafBlock = readerDetection.isLeafBlock;
export const isVisualBox = readerDetection.isVisualBox;
export const isSemanticGroup = readerDetection.isSemanticGroup;
export const isRepeatedPeerContainer = readerDetection.isRepeatedPeerContainer;
export const isTinyRepeatedSet = readerDetection.isTinyRepeatedSet;
export const classifyBlock = readerDetection.classifyBlock;
export const collectReaderObjects = readerDetection.collectReaderObjects;
