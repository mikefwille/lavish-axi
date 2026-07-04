/* global CSS, Element, MediaSource, MutationObserver, NodeFilter, ResizeObserver, document, getComputedStyle, parent, window */

import * as mermaidHelpers from "./mermaid-node.js";
import * as readAloudHelpers from "./read-aloud.js";
import * as readerObjectHelpers from "./reader-objects.js";

export const LAVISH_INTERNAL_QUEUE_KEY = "_lavishQueueKey";

// Derive the browser-only replacement key used to collapse unsent updates for the same input.
// The key is stripped by the chrome before prompts are sent to the server or returned by poll.
export function deriveLavishQueueKey(element, options = {}) {
  function stringValue(value) {
    return value === null || value === undefined ? "" : String(value);
  }

  function attributeValue(el, name) {
    if (!el) return "";
    if (el.getAttribute) {
      const value = el.getAttribute(name);
      if (value !== null && value !== undefined) return value;
    }
    return el[name] || "";
  }

  function tagName(el) {
    return stringValue(el?.tagName || el?.nodeName).toLowerCase();
  }

  function closestElementMatching(el, selector) {
    return el && el.closest ? el.closest(selector) : null;
  }

  function elementPath(el) {
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && parts.length < 6) {
      let part = tagName(node) || "element";
      const id = stringValue(attributeValue(node, "id") || node.id).trim();
      if (id) {
        part += `#${id}`;
        parts.unshift(part);
        break;
      }

      const parent = node.parentElement;
      if (parent && parent.children) {
        const siblings = [...parent.children].filter((child) => tagName(child) === tagName(node));
        if (siblings.length > 1) part += `:nth-of-type(${siblings.indexOf(node) + 1})`;
      }
      parts.unshift(part);
      node = parent;
    }
    return parts.join(" > ");
  }

  function scopeKey(el) {
    const scope = closestElementMatching(el, "form,fieldset") || el?.parentElement || el;
    const tag = tagName(scope) || "scope";
    const explicit = stringValue(
      attributeValue(scope, "data-lavish-question") || attributeValue(scope, "id") || attributeValue(scope, "name"),
    ).trim();
    if (explicit) return `${tag}:${explicit}`;
    return elementPath(scope) || tag;
  }

  function controlIdentity(el) {
    const identity = stringValue(attributeValue(el, "name") || attributeValue(el, "id") || el?.name).trim();
    if (identity) return identity;
    return elementPath(el);
  }

  function isKeyedInputType(type) {
    return !new Set(["button", "submit", "reset", "file", "image", "hidden", "radio", "checkbox"]).has(type);
  }

  if (Object.hasOwn(options, "queueKey")) {
    return stringValue(options.queueKey).trim();
  }

  const question = closestElementMatching(element, "[data-lavish-question]");
  const questionKey = stringValue(attributeValue(question, "data-lavish-question")).trim();
  if (questionKey) return `question:${questionKey}`;

  const tag = tagName(element);
  const type = stringValue(attributeValue(element, "type") || element?.type).toLowerCase();
  const scope = scopeKey(element);

  if (tag === "input" && type === "radio") {
    const name = stringValue(attributeValue(element, "name") || element?.name).trim();
    if (name) return `radio:${scope}:${name}`;
    return "";
  }

  if (tag === "input" && type === "checkbox") {
    const identity = controlIdentity(element);
    const explicitValue = stringValue(element?.getAttribute ? element.getAttribute("value") : "").trim();
    const option = explicitValue || stringValue(attributeValue(element, "id") || elementPath(element)).trim();
    if (identity) return `checkbox:${scope}:${identity}:${option}`;
    return "";
  }

  if (tag === "select" || tag === "textarea" || (tag === "input" && isKeyedInputType(type))) {
    const identity = controlIdentity(element);
    if (identity) return `field:${scope}:${identity}`;
  }

  return "";
}

export function isNativeInteractiveControl(el) {
  return !!(
    el &&
    el.closest &&
    el.closest(
      "button,input,select,textarea,option,optgroup,label,summary,[contenteditable]:not([contenteditable='false'])",
    )
  );
}

// Wrapped inline text (a bold phrase or code token that breaks across a line) reports one
// getBoundingClientRect() spanning both lines, so a bounding-box intersection test "overlaps"
// every element sitting in the reflow gap between the fragments even though nothing is actually
// drawn there. Comparing real per-line fragments (getClientRects()) instead only flags overlap
// where rendered pixels of unrelated elements actually collide.
export function fragmentsSignificantlyOverlap(fragmentsA, fragmentsB, { minAreaRatio = 0.25, minAreaPx = 24 } = {}) {
  function rectAreaOf(rect) {
    return Math.max(0, rect.width) * Math.max(0, rect.height);
  }

  function intersectionAreaOf(a, b) {
    const width = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
    const height = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
    return width * height;
  }

  for (const a of fragmentsA) {
    const threshold = Math.min(rectAreaOf(a) * minAreaRatio, minAreaPx);
    for (const b of fragmentsB) {
      if (intersectionAreaOf(a, b) >= threshold) return true;
    }
  }
  return false;
}

// scrollWidth/scrollHeight can only exceed clientWidth/clientHeight when something constrains
// the box's size (a fixed height/width, or a flex/grid item smaller than its content) - a box
// that simply grows to fit its content always has scrollHeight === clientHeight, so this never
// false-positives on ordinary auto-sized elements.
export function classifyHorizontalOverflow({ scrollWidth, clientWidth, overflowX, hasText, isTruncated, epsilon = 1 }) {
  const overflowPx = clientWidth > 0 ? scrollWidth - clientWidth : 0;
  if (overflowPx <= epsilon) return null;
  const clipsText = hasText && (overflowX === "hidden" || overflowX === "clip") && !isTruncated;
  return { overflowPx, kind: clipsText ? "clipped-text" : "element-scroll-overflow" };
}

// Fixed-size badges/buttons/pills usually leave overflow at its default "visible" rather than
// "hidden" - the text doesn't get clipped, it spills out of the box and overlaps neighboring
// content, which is just as broken. Only "auto"/"scroll" are treated as intentional (the user
// can reach the content), so those are the only values this ignores. `clips` distinguishes a
// hard clip (hidden/clip - content invisible) from a visible spill: a spill's overflow bubbles
// into every unconstrained block ancestor's own scrollHeight too, so callers must dedup those
// against the innermost element actually responsible before reporting.
export function classifyVerticalOverflow({ scrollHeight, clientHeight, overflowY, hasText, isTruncated, epsilon = 1 }) {
  const overflowPx = clientHeight > 0 ? scrollHeight - clientHeight : 0;
  if (overflowPx <= epsilon) return null;
  const scrollable = overflowY === "auto" || overflowY === "scroll";
  if (scrollable || !hasText || isTruncated) return null;
  const clips = overflowY === "hidden" || overflowY === "clip";
  return { overflowPx, kind: "clipped-text", clips };
}

export function resolveVisibleSpillCandidates(spillCandidates, { epsilon = 1 } = {}) {
  function spillBottomEdge(candidate) {
    const explicit = Number(candidate.spillBottom);
    if (Number.isFinite(explicit)) return explicit;
    const rectBottom = Number(candidate.rect?.bottom);
    const overflowPx = Number(candidate.overflowPx);
    if (!Number.isFinite(rectBottom) || !Number.isFinite(overflowPx)) return null;
    return rectBottom + overflowPx;
  }

  function sameSpillEdge(candidate, other) {
    const candidateBottom = spillBottomEdge(candidate);
    const otherBottom = spillBottomEdge(other);
    return candidateBottom !== null && otherBottom !== null && Math.abs(candidateBottom - otherBottom) <= epsilon;
  }

  return spillCandidates.filter(
    (candidate) =>
      !spillCandidates.some(
        (other) => other.el !== candidate.el && candidate.el.contains(other.el) && sameSpillEdge(candidate, other),
      ),
  );
}

export function createArtifactSdk(
  deriveQueueKey,
  isNativeInteractive = isNativeInteractiveControl,
  mermaid = mermaidHelpers,
  readAloud = readAloudHelpers,
  reader = readerObjectHelpers,
) {
  const { isMermaidSvg, mermaidNodeFrom, mermaidNodeElement } = mermaid;
  const { splitTextRuns, buildSpeechText, createAlignmentConsumer, findActiveWordIndex } = readAloud;
  const { collectReaderObjects } = reader;
  let annotationMode = true;
  // Reader mode is the third top-bar mode (Explore / Annotate / Read). While it is
  // on, annotation is off and hovering an object reveals a floating play button.
  let readMode = false;
  let hovered = null;
  let selected = null;
  let ignoreNextClick = false;
  let shadow = null;
  let counter = 0;
  const ids = new WeakMap();

  function uid(el) {
    if (!ids.has(el)) ids.set(el, String(++counter));
    return ids.get(el);
  }

  function escapeAnnotationText(value) {
    return String(value).replace(
      /[&<>"']/g,
      (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char],
    );
  }

  function selector(el) {
    if (!el || !el.tagName) return "";

    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && parts.length < 5) {
      let part = node.tagName.toLowerCase();
      if (node.id) {
        part += "#" + CSS.escape(node.id);
        parts.unshift(part);
        break;
      }

      const parent = node.parentElement;
      if (parent) {
        // Exclude runtime-only read-aloud word spans so the index matches the
        // on-disk (non-tokenized) artifact even after read-aloud has run.
        const same = [...parent.children].filter((x) => x.tagName === node.tagName && !isReadWord(x));
        if (same.length > 1) part += ":nth-of-type(" + (same.indexOf(node) + 1) + ")";
      }
      parts.unshift(part);
      node = parent;
    }

    return parts.join(" > ");
  }

  function context(el) {
    const base = {
      uid: uid(el),
      selector: selector(el),
      tag: (el.tagName || "").toLowerCase(),
      text: (el.innerText || el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 240),
    };

    const mermaidNode = mermaidNodeFrom(el, selector);
    if (mermaidNode) {
      base.tag = "mermaid-node";
      base.text = mermaidNode.label || base.text;
      base.target = mermaidNode;
    }

    return base;
  }

  // Hover and click must outline the exact element they annotate. Clicking inside
  // a Mermaid diagram annotates the whole <g> node, so resolve a raw event target
  // up to that node before highlighting; every other element annotates itself.
  // Read-aloud wraps each word in a `.lavish-read-word` span at runtime; those are
  // an implementation detail, so an event landing on one annotates the logical
  // block it lives in (restoring pre-tokenization annotation behavior) instead of
  // a single word.
  function annotationTargetEl(el) {
    const node = mermaidNodeElement(el) || el;
    const wordSpan = node && node.closest ? node.closest(".lavish-read-word") : null;
    return wordSpan?.parentElement || node;
  }

  // ---------------------------------------------------------------------------
  // Mermaid diagram enhancement: pan/zoom in explore mode, freeze in annotate
  // mode. All of this operates on the rendered SVG only; the saved artifact is
  // never modified, so a diagram still renders identically when opened directly.
  // Node identity/label extraction lives in the injected `mermaid` helpers so it
  // can be unit tested and shared with the server-side target validator.
  // ---------------------------------------------------------------------------

  const mermaidViewports = new WeakMap();

  function findMermaidSvgs() {
    const svgs = new Set();
    for (const svg of document.querySelectorAll("svg")) {
      if (isMermaidSvg(svg)) svgs.add(svg);
    }
    return [...svgs];
  }

  // A minimal, dependency-free viewBox-based pan/zoom. Kept small on purpose:
  // "nodes only" annotation plus freeze-on-annotate means we do not need
  // momentum, gestures, or a full pan/zoom library here. svg-pan-zoom is a
  // documented drop-in upgrade if richer interaction is wanted later.
  function createViewport(svg) {
    const bbox = svg.getBBox ? safeBBox(svg) : null;
    const initial = readViewBox(svg) || (bbox ? { x: bbox.x, y: bbox.y, w: bbox.width, h: bbox.height } : null);
    if (!initial) return null;
    svg.setAttribute("viewBox", `${initial.x} ${initial.y} ${initial.w} ${initial.h}`);

    const view = { ...initial };
    let frozen = false;
    let panning = null;

    function apply() {
      svg.setAttribute("viewBox", `${view.x} ${view.y} ${view.w} ${view.h}`);
    }
    function reset() {
      Object.assign(view, initial);
      apply();
    }
    function zoomAt(clientX, clientY, factor) {
      const rect = svg.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const px = (clientX - rect.left) / rect.width;
      const py = (clientY - rect.top) / rect.height;
      const fx = view.x + view.w * px;
      const fy = view.y + view.h * py;
      const next = Math.min(Math.max(view.w * factor, initial.w / 40), initial.w * 8);
      const scale = next / view.w;
      view.w = next;
      view.h *= scale;
      view.x = fx - (fx - view.x) * scale;
      view.y = fy - (fy - view.y) * scale;
      apply();
    }

    function onWheel(event) {
      if (frozen) return;
      event.preventDefault();
      zoomAt(event.clientX, event.clientY, event.deltaY > 0 ? 1.15 : 1 / 1.15);
    }
    function onPointerDown(event) {
      if (frozen || event.button !== 0) return;
      panning = { x: event.clientX, y: event.clientY, vx: view.x, vy: view.y };
      svg.setPointerCapture?.(event.pointerId);
      svg.style.cursor = "grabbing";
    }
    function onPointerMove(event) {
      if (!panning) return;
      const rect = svg.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      view.x = panning.vx - ((event.clientX - panning.x) / rect.width) * view.w;
      view.y = panning.vy - ((event.clientY - panning.y) / rect.height) * view.h;
      apply();
    }
    function onPointerUp(event) {
      panning = null;
      svg.releasePointerCapture?.(event.pointerId);
      svg.style.cursor = frozen ? "" : "grab";
    }

    svg.addEventListener("wheel", onWheel, { passive: false });
    svg.addEventListener("pointerdown", onPointerDown);
    svg.addEventListener("pointermove", onPointerMove);
    svg.addEventListener("pointerup", onPointerUp);
    svg.addEventListener("pointercancel", onPointerUp);

    function setFrozen(next) {
      frozen = !!next;
      panning = null;
      svg.style.cursor = frozen ? "" : "grab";
      svg.style.touchAction = frozen ? "" : "none";
    }
    setFrozen(false);

    return { reset, setFrozen };
  }

  function safeBBox(svg) {
    try {
      return svg.getBBox();
    } catch {
      return null;
    }
  }

  function readViewBox(svg) {
    const raw = svg.getAttribute?.("viewBox");
    if (!raw) return null;
    const parts = raw
      .trim()
      .split(/[\s,]+/)
      .map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return null;
    return { x: parts[0], y: parts[1], w: parts[2], h: parts[3] };
  }

  function enhanceMermaid() {
    for (const svg of findMermaidSvgs()) {
      if (mermaidViewports.has(svg)) continue;
      const viewport = createViewport(svg);
      if (viewport) {
        viewport.setFrozen(annotationMode);
        mermaidViewports.set(svg, viewport);
      }
    }
  }

  let mermaidEnhanceScheduled = false;
  function scheduleMermaidEnhance() {
    if (mermaidEnhanceScheduled) return;
    mermaidEnhanceScheduled = true;
    const run = () => {
      mermaidEnhanceScheduled = false;
      enhanceMermaid();
    };
    if (typeof window.requestAnimationFrame === "function") window.requestAnimationFrame(run);
    else window.setTimeout(run, 50);
  }

  function setMermaidFrozen(frozen) {
    for (const svg of findMermaidSvgs()) {
      mermaidViewports.get(svg)?.setFrozen(frozen);
    }
  }

  function closestElement(node) {
    if (!node) return document.body;
    if (node.nodeType === 1) return node;
    return node.parentElement || document.body;
  }

  function nodePath(node, root) {
    const path = [];
    let current = node;
    while (current && current !== root) {
      const parentNode = current.parentNode;
      if (!parentNode) break;
      path.unshift([...parentNode.childNodes].indexOf(current));
      current = parentNode;
    }
    return path;
  }

  function rangeBoundary(node, offset) {
    const el = closestElement(node);
    return {
      selector: selector(el),
      path: nodePath(node, el),
      offset: Number(offset) || 0,
    };
  }

  function textSelectionContext(selection) {
    if (!selection || selection.rangeCount === 0) return null;

    const range = selection.getRangeAt(0);
    const text = selection.toString().trim().replace(/\s+/g, " ");
    if (range.collapsed || !text) return null;

    const ancestor = closestElement(range.commonAncestorContainer);
    if (isLavishUi(ancestor) || isLavishAction(ancestor) || isInteractiveControl(ancestor)) return null;

    const commonAncestorSelector = selector(ancestor);
    const target = {
      type: "text-range",
      text,
      selector: commonAncestorSelector,
      commonAncestorSelector,
      start: rangeBoundary(range.startContainer, range.startOffset),
      end: rangeBoundary(range.endContainer, range.endOffset),
    };

    return {
      uid: "",
      selector: commonAncestorSelector,
      tag: "text",
      text: text.slice(0, 240),
      target,
      element: ancestor,
      range: range.cloneRange(),
    };
  }

  function isLavishUi(el) {
    return !!(el && el.closest && el.closest("[data-lavish-ui]"));
  }

  function isLavishAction(el) {
    return !!(el && el.closest && el.closest("[data-lavish-action]"));
  }

  // Read-aloud wraps each article word in a runtime-only `.lavish-read-word` span.
  // Those spans are an implementation detail: they must not appear as their own
  // lines in DOM snapshots, and they must not shift `:nth-of-type()` counts for
  // author elements in generated selectors (which are matched against the
  // non-tokenized on-disk artifact).
  function isReadWord(el) {
    return !!(el && el.classList && el.classList.contains("lavish-read-word"));
  }

  // Native interactive controls (radios, checkboxes, inputs, selects, buttons,
  // labels, disclosure summaries, editable regions) should toggle/focus/type
  // natively instead of triggering annotation, just like elements marked with
  // data-lavish-action.
  function isInteractiveControl(el) {
    return isNativeInteractive(el);
  }

  function highlightElement(el) {
    if (!el) return;
    el.style.outline = "var(--lavish-annotate-outline,2px solid #f4c95d)";
    el.style.outlineOffset = "var(--lavish-annotate-offset,2px)";
  }

  function clearHighlight(el) {
    if (el) el.style.outline = "";
  }

  function clearTextHighlight() {
    if (!shadow) return;
    for (const el of [...shadow.querySelectorAll(".lavish-text-highlight")]) el.remove();
  }

  function highlightTextRange(range) {
    clearTextHighlight();
    const root = ensureShadow();
    for (const rect of [...range.getClientRects()]) {
      if (rect.width <= 0 || rect.height <= 0) continue;
      const mark = document.createElement("div");
      mark.className = "lavish-text-highlight";
      mark.style.left = rect.left + "px";
      mark.style.top = rect.top + "px";
      mark.style.width = rect.width + "px";
      mark.style.height = rect.height + "px";
      root.appendChild(mark);
    }
  }

  function setAnnotationMode(enabled) {
    annotationMode = !!enabled;
    let style = document.getElementById("lavish-cursor-style");
    if (annotationMode && !style) {
      style = document.createElement("style");
      style.id = "lavish-cursor-style";
      style.textContent =
        ":root{--lavish-accent:#f4c95d;--lavish-annotate-outline:2px solid var(--lavish-accent);--lavish-annotate-offset:2px}*{cursor:default!important}[data-lavish-action],[data-lavish-action] *{cursor:pointer!important}input,textarea,[contenteditable]:not([contenteditable='false']){cursor:text!important}button,select,label,option,input[type='button'],input[type='submit'],input[type='reset'],input[type='checkbox'],input[type='radio'],input[type='file'],input[type='color'],input[type='range'],input[type='image']{cursor:pointer!important}";
      document.head.appendChild(style);
    }
    if (!annotationMode && style) style.remove();
    if (!annotationMode) closeCard();

    // Freeze Mermaid pan/zoom while annotating so nodes sit at stable screen
    // positions and a click resolves cleanly to one node instead of panning.
    setMermaidFrozen(annotationMode);
  }

  // The three top-bar modes are mutually exclusive; the chrome owns which is
  // active and posts `lavish:setMode`. Annotate keeps the existing click-to-
  // annotate behavior; Read reveals per-object play buttons on hover; Explore is
  // neither (free interaction / Mermaid pan-zoom).
  function setMode(mode) {
    readMode = mode === "read";
    setAnnotationMode(mode === "annotate");
    if (readMode) {
      ensureReaderRuntime();
      scheduleReaderCollect();
    } else {
      hideReaderAffordance();
    }
  }

  function queuePrompt(prompt, options = {}) {
    const originElement = options.element || document.activeElement || document.body;
    /** @type {{ uid: string, prompt: string, selector: string, tag: string, text: string, target?: unknown, _lavishQueueKey?: string }} */
    const item = {
      ...context(originElement),
      prompt: String(prompt || ""),
    };
    const queueKey = typeof deriveQueueKey === "function" ? deriveQueueKey(originElement, options) : "";
    if (queueKey) item._lavishQueueKey = String(queueKey);

    if (options.uid) item.uid = String(options.uid);
    if (options.selector) item.selector = String(options.selector);
    if (options.tag) item.tag = String(options.tag);
    if (options.text) item.text = String(options.text);
    if (options.target) item.target = options.target;
    if (options.data) item.prompt += "\n\nContext data:\n" + JSON.stringify(options.data, null, 2);

    parent.postMessage({ type: "lavish:queuePrompt", prompt: item }, "*");
  }

  function sendQueuedPrompts() {
    parent.postMessage({ type: "lavish:sendQueuedPrompts" }, "*");
  }

  function endSession() {
    parent.postMessage({ type: "lavish:endSession" }, "*");
  }

  function snapshot() {
    const lines = [];

    function walk(el, depth) {
      if (!(el instanceof Element) || depth > 6 || isLavishUi(el)) return;
      // Skip runtime-only read-aloud word spans; the parent block already carries
      // their text, so emitting one line per word would balloon the snapshot.
      if (isReadWord(el)) return;

      const c = context(el);
      const name = c.text ? ' "' + c.text.slice(0, 80).replace(/"/g, "'") + '"' : "";
      lines.push("  ".repeat(depth) + "uid=" + c.uid + " " + c.tag + name);
      for (const child of el.children) walk(child, depth + 1);
    }

    walk(document.body, 0);
    return lines.join("\n");
  }

  const layoutAuditOverflowEpsilon = 1;
  const layoutAuditErrorOverflowPx = 4;
  const layoutAuditSettleMs = 180;
  const layoutAuditMaxWaitMs = 2000;
  let layoutAuditTimer = 0;
  let layoutAuditRun = 0;
  let lastLayoutAuditSignature = null;

  function toPixelNumber(value) {
    const parsed = Number.parseFloat(String(value || "0"));
    return Number.isFinite(parsed) ? parsed : 0;
  }

  function roundedOverflowPx(value) {
    return Math.round(Math.max(0, value) * 10) / 10;
  }

  function overflowSeverity(overflowPx) {
    return overflowPx > layoutAuditErrorOverflowPx ? "error" : "warning";
  }

  function elementText(el) {
    return String(el?.innerText || el?.textContent || "")
      .trim()
      .replace(/\s+/g, " ");
  }

  function hasReadableText(el) {
    return elementText(el).length > 0;
  }

  function rectArea(rect) {
    return Math.max(0, rect.width) * Math.max(0, rect.height);
  }

  function isVisibleForLayoutAudit(el, rect = el.getBoundingClientRect()) {
    if (!el || isLavishUi(el) || rect.width <= 0 || rect.height <= 0) return false;
    const style = getComputedStyle(el);
    return style.display !== "none" && style.visibility !== "hidden" && style.opacity !== "0";
  }

  function isIntentionalHorizontalScroller(el) {
    if (!el || el === document.body || el === document.documentElement) return false;
    const overflowX = getComputedStyle(el).overflowX;
    return overflowX === "auto" || overflowX === "scroll";
  }

  function hasIntentionalHorizontalScrollerAncestor(el) {
    let node = el;
    while (node && node.nodeType === 1 && node !== document.body && node !== document.documentElement) {
      if (isIntentionalHorizontalScroller(node)) return true;
      node = node.parentElement;
    }
    return false;
  }

  function contentBoxRect(el) {
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    const borderLeft = toPixelNumber(style.borderLeftWidth);
    const borderRight = toPixelNumber(style.borderRightWidth);
    const borderTop = toPixelNumber(style.borderTopWidth);
    const borderBottom = toPixelNumber(style.borderBottomWidth);
    const paddingLeft = toPixelNumber(style.paddingLeft);
    const paddingRight = toPixelNumber(style.paddingRight);
    const paddingTop = toPixelNumber(style.paddingTop);
    const paddingBottom = toPixelNumber(style.paddingBottom);
    return {
      left: rect.left + borderLeft + paddingLeft,
      right: rect.right - borderRight - paddingRight,
      top: rect.top + borderTop + paddingTop,
      bottom: rect.bottom - borderBottom - paddingBottom,
    };
  }

  function collectLayoutAuditElements() {
    const elements = [];

    function walk(el) {
      if (!(el instanceof Element) || isLavishUi(el)) return;
      if (isIntentionalHorizontalScroller(el)) return;
      elements.push(el);
      for (const child of el.children) walk(child);
    }

    if (document.body) walk(document.body);
    return elements;
  }

  function pushLayoutFinding(findings, seen, finding) {
    const selectorValue = finding.selector || "";
    const key = `${finding.kind}:${selectorValue}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push({
      selector: selectorValue,
      kind: String(finding.kind || "layout-warning"),
      overflowPx: roundedOverflowPx(finding.overflowPx),
      viewportWidth: Math.round(Number(finding.viewportWidth) || window.innerWidth || 0),
      severity: finding.severity === "warning" ? "warning" : "error",
    });
  }

  function isIntentionalTextTruncation(style) {
    return style.textOverflow === "ellipsis" || Number.parseInt(style.webkitLineClamp || "0", 10) > 0;
  }

  function auditElementOverflow(el, viewportWidth, findings, seen, spillCandidates) {
    if (el === document.body || el === document.documentElement || hasIntentionalHorizontalScrollerAncestor(el)) return;

    const rect = el.getBoundingClientRect();
    if (!isVisibleForLayoutAudit(el, rect)) return;

    const style = getComputedStyle(el);
    const hasText = hasReadableText(el);
    const isTruncated = isIntentionalTextTruncation(style);

    const horizontal = classifyHorizontalOverflow({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
      overflowX: style.overflowX,
      hasText,
      isTruncated,
      epsilon: layoutAuditOverflowEpsilon,
    });
    if (horizontal) {
      pushLayoutFinding(findings, seen, {
        selector: selector(el),
        kind: horizontal.kind,
        overflowPx: horizontal.overflowPx,
        viewportWidth,
        severity: horizontal.kind === "clipped-text" ? "error" : overflowSeverity(horizontal.overflowPx),
      });
    }

    const vertical = classifyVerticalOverflow({
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
      overflowY: style.overflowY,
      hasText,
      isTruncated,
      epsilon: layoutAuditOverflowEpsilon,
    });
    if (vertical) {
      if (vertical.clips) {
        pushLayoutFinding(findings, seen, {
          selector: selector(el),
          kind: vertical.kind,
          overflowPx: vertical.overflowPx,
          viewportWidth,
          severity: "error",
        });
      } else {
        spillCandidates.push({
          el,
          selector: selector(el),
          overflowPx: vertical.overflowPx,
          viewportWidth,
          spillBottom: rect.bottom + vertical.overflowPx,
        });
      }
    }

    const parent = el.parentElement;
    if (!parent || parent === document.body || parent === document.documentElement) return;
    if (hasIntentionalHorizontalScrollerAncestor(parent)) return;

    const parentBox = contentBoxRect(parent);
    const parentOverflowPx = rect.right - parentBox.right;
    if (parentOverflowPx > layoutAuditOverflowEpsilon && rectArea(rect) > 1) {
      const positionedOffCanvas =
        style.position === "absolute" || style.position === "fixed" || style.position === "sticky";
      pushLayoutFinding(findings, seen, {
        selector: selector(el),
        kind: "element-parent-overflow",
        overflowPx: parentOverflowPx,
        viewportWidth,
        severity: positionedOffCanvas ? "warning" : overflowSeverity(parentOverflowPx),
      });
    }
  }

  function resolveSpillCandidates(spillCandidates, findings, seen) {
    for (const candidate of resolveVisibleSpillCandidates(spillCandidates, { epsilon: layoutAuditOverflowEpsilon })) {
      pushLayoutFinding(findings, seen, {
        selector: candidate.selector,
        kind: "clipped-text",
        overflowPx: candidate.overflowPx,
        viewportWidth: candidate.viewportWidth,
        severity: "error",
      });
    }
  }

  // getClientRects() returns one rect per rendered line fragment; falls back to the bounding
  // rect for elements the browser doesn't fragment (e.g. replaced elements).
  function elementLineFragments(el) {
    const rects = [...el.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
    if (rects.length) return rects;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 ? [rect] : [];
  }

  function auditOverlappingText(elements, viewportWidth, findings, seen) {
    const candidates = elements
      .filter((el) => el.children.length === 0 && hasReadableText(el))
      .filter((el) => isVisibleForLayoutAudit(el))
      .filter((el) => getComputedStyle(el).position === "static")
      .slice(0, 200);

    for (const el of candidates) {
      const fragments = elementLineFragments(el);
      let flagged = false;

      for (const rect of fragments) {
        if (flagged) break;
        if (rectArea(rect) < 16) continue;
        const points = [
          { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 },
          { x: rect.left + Math.min(4, rect.width / 2), y: rect.top + Math.min(4, rect.height / 2) },
          { x: rect.right - Math.min(4, rect.width / 2), y: rect.bottom - Math.min(4, rect.height / 2) },
        ];
        for (const point of points) {
          if (point.x < 0 || point.y < 0 || point.x > viewportWidth || point.y > window.innerHeight) continue;
          const top = document.elementFromPoint(point.x, point.y);
          if (!(top instanceof Element) || top === el || el.contains(top) || top.contains(el) || isLavishUi(top))
            continue;
          if (hasIntentionalHorizontalScrollerAncestor(top)) continue;
          if (getComputedStyle(top).position !== "static") continue;
          if (!fragmentsSignificantlyOverlap([rect], elementLineFragments(top))) continue;
          pushLayoutFinding(findings, seen, {
            selector: selector(el),
            kind: "overlapping-text",
            overflowPx: 0,
            viewportWidth,
            // Heuristic and sampling-based even after fragment-aware matching, so it stays a
            // warning rather than holding the open-time gate the way a real clip/overflow does.
            severity: "warning",
          });
          flagged = true;
          break;
        }
      }
    }
  }

  function auditLayout() {
    const viewportWidth = window.innerWidth || document.documentElement.clientWidth || 0;
    const findings = [];
    const seen = new Set();
    const pageOverflowPx = document.documentElement.scrollWidth - viewportWidth;
    if (pageOverflowPx > layoutAuditOverflowEpsilon) {
      pushLayoutFinding(findings, seen, {
        selector: "html",
        kind: "page-horizontal-overflow",
        overflowPx: pageOverflowPx,
        viewportWidth,
        severity: overflowSeverity(pageOverflowPx),
      });
    }

    const elements = collectLayoutAuditElements();
    const spillCandidates = [];
    for (const el of elements) auditElementOverflow(el, viewportWidth, findings, seen, spillCandidates);
    resolveSpillCandidates(spillCandidates, findings, seen);
    auditOverlappingText(elements, viewportWidth, findings, seen);
    return findings;
  }

  function waitForDocumentFontsReady() {
    try {
      if (document.fonts?.ready) return document.fonts.ready.catch(() => {});
    } catch {
      // Ignore font readiness failures. The ResizeObserver settle below is still a safety net.
    }
    return Promise.resolve();
  }

  function waitForAnimationFrames(count) {
    return new Promise((resolve) => {
      function step(remaining) {
        if (remaining <= 0) {
          resolve();
          return;
        }
        const next = () => step(remaining - 1);
        if (window.requestAnimationFrame) {
          window.requestAnimationFrame(next);
        } else {
          window.setTimeout(next, 16);
        }
      }
      step(count);
    });
  }

  function waitForResizeObserverSettle() {
    return new Promise((resolve) => {
      let observer = null;
      let settleTimer = 0;
      let maxTimer = 0;
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        if (settleTimer) window.clearTimeout(settleTimer);
        if (maxTimer) window.clearTimeout(maxTimer);
        if (observer) observer.disconnect();
        resolve();
      };
      const scheduleFinish = () => {
        if (settleTimer) window.clearTimeout(settleTimer);
        settleTimer = window.setTimeout(finish, layoutAuditSettleMs);
      };

      if (typeof ResizeObserver !== "undefined") {
        observer = new ResizeObserver(scheduleFinish);
        const observed = [document.documentElement, document.body, ...[...(document.body?.querySelectorAll("*") || [])]]
          .filter(Boolean)
          .slice(0, 800);
        for (const el of observed) observer.observe(el);
      }

      scheduleFinish();
      maxTimer = window.setTimeout(finish, layoutAuditMaxWaitMs);
    });
  }

  async function runLayoutAudit(runId) {
    await waitForDocumentFontsReady();
    await waitForResizeObserverSettle();
    await waitForAnimationFrames(2);
    if (runId !== layoutAuditRun) return;
    const layout_warnings = auditLayout();
    const signature = JSON.stringify(layout_warnings);
    if (signature === lastLayoutAuditSignature) return;
    lastLayoutAuditSignature = signature;
    parent.postMessage({ type: "lavish:layoutWarnings", layout_warnings }, "*");
  }

  function scheduleLayoutAudit() {
    if (layoutAuditTimer) window.clearTimeout(layoutAuditTimer);
    const runId = ++layoutAuditRun;
    layoutAuditTimer = window.setTimeout(() => {
      runLayoutAudit(runId).catch(() => {});
    }, 50);
  }

  function startLayoutAudit() {
    scheduleLayoutAudit();
    window.addEventListener("load", scheduleLayoutAudit, { once: true });
    window.addEventListener("resize", scheduleLayoutAudit, { passive: true });
  }

  function ensureShadow() {
    if (shadow) return shadow;

    const host = document.createElement("div");
    host.className = "lavish-annotation-root";
    host.setAttribute("data-lavish-ui", "annotation-root");
    document.documentElement.appendChild(host);

    shadow = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = `:host{all:initial;position:fixed;z-index:2147483647;left:0;top:0;color-scheme:dark;--ink-900:#0f1115;--ink-800:#11141a;--ink-700:#171a21;--ink-600:#1c212b;--steel-700:#2a2f3a;--steel-600:#303745;--steel-500:#3c4557;--steel-400:#8c96aa;--steel-300:#aeb6c6;--steel-200:#b9c0cf;--steel-100:#d8deea;--cream-50:#fffbf3;--cream-100:#f7f3ea;--cream-200:#e8e1cf;--brass-500:#f4c95d;--brass-400:#ffd877;--brass-ink:#17130a;--bg:var(--ink-900);--bg-panel:var(--ink-800);--bg-elevated:var(--ink-600);--fg:var(--cream-100);--fg-faint:var(--steel-300);--border:var(--steel-600);--accent:#f4c95d;--accent-hover:#ffd877;--font-sans:Geist,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;--font-mono:"Geist Mono",ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;--radius-md:10px;--radius-xl:14px;--shadow-floating:0 20px 70px rgba(0,0,0,.35);font-family:var(--font-sans)}*{box-sizing:border-box}:focus-visible{outline:2px solid var(--accent);outline-offset:2px}.lavish-text-highlight{position:fixed;pointer-events:none;background:rgba(244,201,93,.28);border-radius:2px;box-shadow:0 0 0 1px rgba(244,201,93,.45)}.lavish-annotation-card{position:fixed;width:min(320px,calc(100vw - 24px));padding:12px;border-radius:var(--radius-xl);background:var(--bg-panel);color:var(--fg);border:1px solid var(--accent);box-shadow:var(--shadow-floating);font:14px/1.4 var(--font-sans)}.lavish-heading{font-weight:700;margin-bottom:6px}.lavish-annotation-card textarea{width:100%;min-height:86px;resize:vertical;border-radius:var(--radius-md);border:1px solid var(--border);background:var(--bg);color:var(--fg);padding:9px;font:inherit;font-family:var(--font-sans)}.lavish-annotation-card textarea::placeholder{color:var(--fg-faint)}.lavish-annotation-card .lavish-hint{margin-top:6px;font-size:11px;color:var(--fg-faint)}.lavish-annotation-card .lavish-row{display:flex;gap:8px;justify-content:flex-end;margin-top:8px}.lavish-annotation-card button{border:0;border-radius:var(--radius-md);padding:8px 10px;font-family:var(--font-sans);font-size:13px;font-weight:700;cursor:pointer}.lavish-annotation-card button:active{opacity:.85}.lavish-annotation-card .lavish-send{background:var(--accent);color:var(--brass-ink)}.lavish-annotation-card .lavish-send:hover{background:var(--accent-hover)}.lavish-annotation-card .lavish-cancel{background:var(--steel-700);color:var(--fg)}`;
    shadow.appendChild(style);
    return shadow;
  }

  function closeCard() {
    if (shadow) {
      for (const el of [...shadow.querySelectorAll(".lavish-annotation-card")]) el.remove();
    }
    clearHighlight(hovered);
    clearHighlight(selected);
    hovered = null;
    clearTextHighlight();
    selected = null;
  }

  function showAnnotationCard(target, options = {}) {
    const root = ensureShadow();
    closeCard();

    const c = options.context || context(target);
    let anchor = target;
    if (options.range) {
      highlightTextRange(options.range);
    } else {
      anchor = annotationTargetEl(target);
      selected = anchor;
      highlightElement(selected);
    }

    const rect = options.range ? options.range.getBoundingClientRect() : anchor.getBoundingClientRect();
    const card = document.createElement("div");
    card.className = "lavish-annotation-card";
    const nodeLabel = c.tag === "mermaid-node" ? c.target?.label || c.text || "" : "";
    const heading =
      c.tag === "text"
        ? "Annotate text"
        : c.tag === "mermaid-node"
          ? "Annotate node" + (nodeLabel ? ": " + escapeAnnotationText(nodeLabel) : "")
          : "Annotate &lt;" + c.tag + "&gt;";
    const placeholder =
      c.tag === "text"
        ? "Tell the agent what to change about this text..."
        : c.tag === "mermaid-node"
          ? "Tell the agent what to change about this diagram node..."
          : "Tell the agent what to change about this element...";
    card.innerHTML =
      '<div class="lavish-heading">' +
      heading +
      '</div><textarea placeholder="' +
      placeholder +
      '"></textarea><div class="lavish-hint">Enter to queue &middot; ' +
      (/Mac|iP(hone|ad|od)/.test(navigator.platform) ? "⌘" : "Ctrl") +
      '+Enter to send now</div><div class="lavish-row"><button class="lavish-cancel" type="button">Cancel</button><button class="lavish-send" type="button">Queue</button></div>';
    root.appendChild(card);

    const left = Math.min(Math.max(12, rect.left), window.innerWidth - card.offsetWidth - 12);
    const top = Math.min(Math.max(12, rect.bottom + 8), window.innerHeight - card.offsetHeight - 12);
    card.style.left = left + "px";
    card.style.top = top + "px";

    const textarea = /** @type {HTMLTextAreaElement | null} */ (card.querySelector("textarea"));
    const cancelButton = /** @type {HTMLButtonElement | null} */ (card.querySelector(".lavish-cancel"));
    const sendButton = /** @type {HTMLButtonElement | null} */ (card.querySelector(".lavish-send"));
    if (!textarea || !cancelButton || !sendButton) return;

    cancelButton.onclick = closeCard;
    sendButton.onclick = () => {
      const prompt = textarea.value.trim();
      if (prompt) queuePrompt(prompt, { ...c, queueKey: "" });
      closeCard();
    };
    textarea.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        const sendNow = (event.ctrlKey || event.metaKey) && !!textarea.value.trim();
        sendButton.click();
        // postMessage delivery is ordered, so the queued prompt lands before the send.
        if (sendNow) sendQueuedPrompts();
      }
    });
    setTimeout(() => textarea.focus(), 0);
  }

  // ---------------------------------------------------------------------------
  // Read-aloud engine: word-synced, in-place highlighting driven by ElevenLabs
  // character-level alignment, played back progressively (gapless) so audio starts
  // on the first streamed chunk instead of waiting for the whole clip.
  //
  // Split across the frame boundary for security: the ElevenLabs API key stays in
  // the chrome (a real origin with localStorage) and the chrome performs the
  // streaming fetch, so the key NEVER enters this sandboxed artifact frame —
  // artifact-authored JS could otherwise listen for the postMessage and exfiltrate
  // it. This half owns only what genuinely needs the article DOM, which the chrome
  // cannot reach: it tokenizes the rendered text into per-word spans and reports the
  // plain reading-order text back to the chrome to synthesize, then, as the chrome
  // forwards each { audioBase64, alignment } chunk, it appends the audio to a
  // MediaSource for gapless playback and assigns per-word timing from the alignment
  // stream (via a progressive `createAlignmentConsumer`), advancing the highlight as
  // words become timed. DOM tokenization is non-destructive and runtime-only — words
  // are wrapped in inline spans in the live iframe only, never in the saved artifact
  // or the export (which strips the SDK), exactly like the Mermaid/layout
  // enhancements. The DOM-free tokenization and streaming alignment math live in the
  // injected `readAloud` helpers so they can be unit tested without a browser.
  // ---------------------------------------------------------------------------

  /** @type {HTMLAudioElement | null} */
  let readAudio = null;

  // Per-object registry (report §4). Reader mode splits the article into small
  // "listen for a bit" objects (a heading + its body, a whole list, a card) via
  // `collectReaderObjects`; each object is tokenized lazily on first play and one
  // ElevenLabs request per object covers it. One audio element plays one object at
  // a time; `readWords`/`readWordSpans` are repointed at the active object so the
  // alignment→highlight math below is byte-for-byte the old whole-doc path.
  /** @typedef {{ text: string, startTime: (number|null), endTime: (number|null) }} ReadWord */
  /** @typedef {{ roots: HTMLElement[], words: ReadWord[], spans: HTMLElement[], tokenized: boolean }} ReadObject */
  /** @type {Map<string, ReadObject>} */
  const readObjects = new Map();
  /** @type {{ id: string, roots: HTMLElement[], words: number }[]} document-order list */
  let readObjectOrder = [];
  let readObjectsCollected = false;
  /** id of the object whose audio the single audio element currently holds. */
  let activeReadObjectId = null;

  /** @type {ReadWord[]} the active object's word list (repointed on switch). */
  let readWords = [];
  /** @type {HTMLElement[]} the active object's word spans (repointed on switch). */
  let readWordSpans = [];
  let readState = "idle";
  let readLastActive = -1;
  let readUserScrolledAt = 0;

  // Streaming playback state (MediaSource Extensions).
  /** @type {MediaSource | null} */
  let readMediaSource = null;
  /** @type {SourceBuffer | null} */
  let readSourceBuffer = null;
  /** @type {Uint8Array[]} */
  let readBufferQueue = [];
  let readAppendInProgress = false;
  let readStreaming = false;
  let readPlaybackStarted = false;
  let readStreamEnded = false;
  /** @type {ReturnType<typeof createAlignmentConsumer> | null} */
  let readAlignmentConsumer = null;
  // Bumped on every stop/new stream so late async callbacks from a superseded
  // stream (sourceopen, append drains) can detect they are stale and bail.
  let readStreamToken = 0;

  function postReadState(state, extra) {
    readState = state;
    parent.postMessage(
      Object.assign({ type: "lavish:readState", state, objectId: activeReadObjectId }, extra || {}),
      "*",
    );
    refreshReaderAffordance();
  }

  function ensureReadStyle() {
    if (document.getElementById("lavish-read-style")) return;
    const style = document.createElement("style");
    style.id = "lavish-read-style";
    style.setAttribute("data-lavish-ui", "read-style");
    // Kept neutral so it reads well over any artifact background in light or dark.
    // Purple mirrors the reference TTS player's highlight system.
    style.textContent =
      ".lavish-read-word{border-radius:3px;transition:background-color .08s ease,box-shadow .08s ease}" +
      ".lavish-read-word.lavish-read-active{background:rgba(168,85,247,.24);box-shadow:0 0 0 1px rgba(168,85,247,.65)}" +
      ".lavish-read-word.lavish-read-played{opacity:.72}";
    (document.head || document.documentElement).appendChild(style);
  }

  function ensureReadAudio() {
    if (readAudio) return readAudio;
    const audio = /** @type {HTMLAudioElement} */ (document.createElement("audio"));
    // Mark as Lavish UI so annotation, the layout audit, and DOM snapshots skip it.
    audio.setAttribute("data-lavish-ui", "read-audio");
    audio.style.display = "none";
    audio.preload = "auto";
    document.documentElement.appendChild(audio);
    audio.addEventListener("timeupdate", syncReadHighlight);
    audio.addEventListener("seeked", syncReadHighlight);
    audio.addEventListener("play", () => postReadState("playing"));
    audio.addEventListener("pause", () => {
      // Only a genuine pause during playback is a "paused" state; ignore the pause
      // events that fire while tearing down a stream or before playback starts.
      if (readState === "playing") postReadState("paused");
    });
    audio.addEventListener("ended", () => {
      clearReadHighlight();
      postReadState("ended");
    });
    readAudio = audio;
    return audio;
  }

  // A text node inside a reader object that should be read + word-wrapped. Mirrors
  // the reader-objects exclusion set (report §3.2): skip Lavish's own runtime nodes,
  // graphics, code, live form controls, editable regions, and hidden/undrawn text
  // so the wrapped words match what `collectReaderObjects` counted as the object's
  // text (keeping the word list 1:1 with the ElevenLabs alignment).
  const readerTokenSkipSelector =
    "script,style,noscript,svg,canvas,pre,form,button,input,select,textarea,option,label,summary," +
    "[data-lavish-ui],[data-lavish-action],[contenteditable]:not([contenteditable='false'])," +
    ".lavish-read-word,[aria-hidden='true']";

  function readerTokenTextNode(node) {
    if (!node || !node.nodeValue || !/\S/.test(node.nodeValue)) return false;
    const parent = node.parentElement;
    if (!parent || !parent.closest) return false;
    if (parent.closest(readerTokenSkipSelector)) return false;
    // Skip text that is not laid out (display:none / detached).
    if (parent.getClientRects && parent.getClientRects().length === 0) return false;
    return true;
  }

  // A stable-across-recollection id for an object, keyed off its first root element
  // (via the same WeakMap `uid` used for annotation). If the DOM mutates so the
  // grouping changes, the first root changes and the object re-tokenizes.
  function readObjectId(roots) {
    return roots && roots[0] ? "ro-" + uid(roots[0]) : "ro-none";
  }

  function sameRoots(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  // (Re)run object detection over the live DOM and rebuild the registry, preserving
  // the tokenization of objects whose roots are unchanged (so a mutation elsewhere
  // never re-wraps or re-charges an untouched object). Reports the ordered id list
  // to the chrome for the Play-all sequencer.
  function collectReadObjects() {
    if (!document.body) return;
    const found = collectReaderObjects(document.body, getComputedStyle);
    /** @type {Map<string, ReadObject>} */
    const next = new Map();
    /** @type {{ id: string, roots: HTMLElement[], words: number }[]} */
    const order = [];
    for (const obj of found) {
      const id = readObjectId(obj.roots);
      if (next.has(id)) continue; // guard against duplicate ids from a shared first root
      const prev = readObjects.get(id);
      const entry =
        prev && sameRoots(prev.roots, obj.roots) ? prev : { roots: obj.roots, words: [], spans: [], tokenized: false };
      entry.roots = obj.roots;
      next.set(id, entry);
      order.push({ id, roots: obj.roots, words: obj.words });
    }
    readObjects.clear();
    for (const [id, entry] of next) readObjects.set(id, entry);
    readObjectOrder = order;
    readObjectsCollected = true;
    parent.postMessage(
      { type: "lavish:readObjects", objects: order.map((o) => ({ id: o.id, wordCount: o.words })) },
      "*",
    );
  }

  // Wrap every word of one object's subtree(s) in inline `.lavish-read-word` spans,
  // in reading order, building the object's parallel word/span lists. Lazy: runs on
  // first play of that object; the wrapping persists only in the live DOM.
  function tokenizeObject(entry) {
    if (!entry || entry.tokenized) return;
    entry.tokenized = true;
    entry.words = [];
    entry.spans = [];
    for (const root of entry.roots) tokenizeReadRoot(root, entry);
  }

  function tokenizeReadRoot(root, entry) {
    if (!root || root.nodeType !== 1) return;
    const textNodes = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => (readerTokenTextNode(node) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT),
    });
    let current = walker.nextNode();
    while (current) {
      textNodes.push(current);
      current = walker.nextNode();
    }
    for (const node of textNodes) {
      const runs = splitTextRuns(node.nodeValue || "");
      if (!runs.some((run) => run.isWord)) continue;
      const fragment = document.createDocumentFragment();
      for (const run of runs) {
        if (!run.isWord) {
          fragment.appendChild(document.createTextNode(run.text));
          continue;
        }
        const span = document.createElement("span");
        span.className = "lavish-read-word";
        span.textContent = run.text;
        fragment.appendChild(span);
        entry.words.push({ text: run.text, startTime: null, endTime: null });
        entry.spans.push(span);
      }
      node.parentNode?.replaceChild(fragment, node);
    }
  }

  // Point the engine (readWords/readWordSpans) at a given object, tokenizing it on
  // first use. Clears the previously-active object's highlight so only one object is
  // ever lit. Returns the object entry (or null if it is gone).
  function setActiveReadObject(id) {
    if (activeReadObjectId === id) {
      const same = readObjects.get(id);
      if (same) {
        tokenizeObject(same);
        readWords = same.words;
        readWordSpans = same.spans;
      }
      return same || null;
    }
    clearReadHighlight();
    activeReadObjectId = id;
    const entry = readObjects.get(id);
    if (!entry) {
      readWords = [];
      readWordSpans = [];
      return null;
    }
    tokenizeObject(entry);
    readWords = entry.words;
    readWordSpans = entry.spans;
    readLastActive = -1;
    return entry;
  }

  function ensureReadObjects() {
    if (!readObjectsCollected) collectReadObjects();
  }

  // Chrome asked us to get object `id` ready: make it active, tokenize it, and hand
  // back its plain reading-order text so the CHROME — which holds the key — calls
  // ElevenLabs. We send only the derived text out and never receive the key in.
  function prepareReadObject(id) {
    ensureReadStyle();
    ensureReadAudio();
    ensureReadObjects();
    let entry = readObjects.get(id);
    if (!entry) {
      collectReadObjects();
      entry = readObjects.get(id);
    }
    if (!entry) {
      postReadState("error", { objectId: id, error: "That section is no longer available." });
      return;
    }
    setActiveReadObject(id);
    const speech = buildSpeechText(entry.words);
    if (!speech.trim()) {
      postReadState("error", { objectId: id, error: "No readable text in this section." });
      return;
    }
    parent.postMessage(
      { type: "lavish:readReady", objectId: id, speechText: speech, wordCount: entry.words.length },
      "*",
    );
  }

  // Tokenize an object WITHOUT making it active, so the chrome can prefetch the next
  // object's audio during Play-all (report §7) without disturbing the current one.
  function resolveReadObjectText(id) {
    ensureReadStyle();
    ensureReadObjects();
    const entry = readObjects.get(id);
    if (!entry) return;
    tokenizeObject(entry);
    parent.postMessage(
      {
        type: "lavish:readObjectText",
        objectId: id,
        speechText: buildSpeechText(entry.words),
        wordCount: entry.words.length,
      },
      "*",
    );
  }

  // ---------------------------------------------------------------------------
  // Reader-mode hover overlay (report §5.2). One floating ▶ button and object
  // outline, positioned in viewport coords from getBoundingClientRect() so nothing
  // is injected into the article flow (no reflow, no export pollution). All nodes
  // live in the SDK shadow root and are data-lavish-ui, so annotation, the layout
  // audit, DOM snapshots, and export all skip them. The button only MESSAGES the
  // chrome (lavish:readControl); it never touches the ElevenLabs key.
  // ---------------------------------------------------------------------------

  const READER_PLAY_SVG =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5.5v13a1 1 0 0 0 1.5.87l11-6.5a1 1 0 0 0 0-1.74l-11-6.5A1 1 0 0 0 7 5.5z"/></svg>';
  const READER_PAUSE_SVG =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6.5" y="5" width="4" height="14" rx="1"/><rect x="13.5" y="5" width="4" height="14" rx="1"/></svg>';

  /** @type {HTMLButtonElement | null} */
  let readerButton = null;
  /** @type {HTMLElement | null} */
  let readerHoverOutline = null;
  /** @type {HTMLElement | null} */
  let readerPlayingOutline = null;
  let readerRuntimeReady = false;
  /** id of the object the hover affordance is currently anchored to. */
  let readerHoverId = null;
  let readerRepositionFrame = 0;
  let readerCollectScheduled = false;
  // Grace timer so the pointer can travel from the object across the gutter to the
  // (out-of-object) play button without the button vanishing mid-trip.
  let readerHideTimer = 0;
  const READER_HIDE_GRACE_MS = 260;

  function ensureReaderRuntime() {
    if (readerRuntimeReady) return;
    readerRuntimeReady = true;
    ensureReadStyle();
    const root = ensureShadow();

    const style = document.createElement("style");
    style.setAttribute("data-lavish-ui", "reader-style");
    style.textContent =
      ".lavish-reader-btn{position:fixed;z-index:2147483647;width:26px;height:26px;display:flex;align-items:center;justify-content:center;border:0;border-radius:50%;background:rgba(168,85,247,.96);color:#fff;cursor:pointer;box-shadow:0 2px 10px rgba(0,0,0,.4);padding:0}" +
      ".lavish-reader-btn:hover{background:#a855f7}" +
      ".lavish-reader-btn svg{width:13px;height:13px;display:block;fill:currentColor}" +
      ".lavish-reader-outline{position:fixed;pointer-events:none;border-radius:6px;box-shadow:0 0 0 2px rgba(168,85,247,.4)}" +
      ".lavish-reader-outline.lavish-reader-playing{box-shadow:0 0 0 2px rgba(168,85,247,.85)}";
    root.appendChild(style);

    readerPlayingOutline = document.createElement("div");
    readerPlayingOutline.className = "lavish-reader-outline lavish-reader-playing";
    readerPlayingOutline.setAttribute("data-lavish-ui", "reader-playing-outline");
    readerPlayingOutline.style.display = "none";
    root.appendChild(readerPlayingOutline);

    readerHoverOutline = document.createElement("div");
    readerHoverOutline.className = "lavish-reader-outline";
    readerHoverOutline.setAttribute("data-lavish-ui", "reader-hover-outline");
    readerHoverOutline.style.display = "none";
    root.appendChild(readerHoverOutline);

    readerButton = document.createElement("button");
    readerButton.type = "button";
    readerButton.className = "lavish-reader-btn";
    readerButton.setAttribute("data-lavish-ui", "reader-play");
    readerButton.setAttribute("aria-label", "Play this section aloud");
    readerButton.innerHTML = READER_PLAY_SVG;
    readerButton.style.display = "none";
    readerButton.addEventListener("click", onReaderButtonClick);
    // Keep the button alive while the pointer is on it, and re-arm the grace hide
    // when the pointer leaves it (these fire inside the shadow root regardless of
    // the document-level hover handler, so the button is never yanked out from
    // under the cursor).
    readerButton.addEventListener("mouseenter", cancelReaderHide);
    readerButton.addEventListener("mouseleave", scheduleReaderHide);
    root.appendChild(readerButton);

    window.addEventListener("resize", scheduleReaderReposition, { passive: true });
    window.addEventListener("scroll", scheduleReaderReposition, { passive: true, capture: true });
  }

  function onReaderButtonClick(event) {
    event.preventDefault();
    event.stopPropagation();
    const id = readerHoverId;
    if (!id) return;
    const isActive = id === activeReadObjectId;
    if (isActive && (readState === "playing" || readState === "loading")) {
      parent.postMessage({ type: "lavish:readControl", action: "pause" }, "*");
    } else {
      parent.postMessage({ type: "lavish:readControl", action: "play", objectId: id }, "*");
    }
  }

  function unionRectOf(roots) {
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    for (const el of roots || []) {
      if (!el || !el.getBoundingClientRect) continue;
      const rc = el.getBoundingClientRect();
      if (rc.width === 0 && rc.height === 0) continue;
      left = Math.min(left, rc.left);
      top = Math.min(top, rc.top);
      right = Math.max(right, rc.right);
      bottom = Math.max(bottom, rc.bottom);
    }
    if (left === Infinity) return null;
    return { left, top, right, bottom, width: right - left, height: bottom - top };
  }

  // The object whose subtree contains `el`, or null. Objects are disjoint
  // (stop-at-first-unit), so the first containing root wins.
  function objectIdAtPoint(el) {
    if (!el || !el.nodeType) return null;
    for (const obj of readObjectOrder) {
      for (const root of obj.roots) {
        if (root === el || (root.contains && root.contains(el))) return obj.id;
      }
    }
    return null;
  }

  function positionOutline(outline, rect) {
    if (!outline) return;
    if (!rect) {
      outline.style.display = "none";
      return;
    }
    outline.style.display = "block";
    outline.style.left = rect.left - 2 + "px";
    outline.style.top = rect.top - 2 + "px";
    outline.style.width = rect.width + 4 + "px";
    outline.style.height = rect.height + 4 + "px";
  }

  const READER_BTN_SIZE = 26;

  function positionReaderButton(rect) {
    if (!readerButton) return;
    if (!rect) {
      readerButton.style.display = "none";
      return;
    }
    // Sit in the left gutter but OVERLAP the object's left edge by a few px, so the
    // button is contiguous with the object's hover area (no dead gap to cross). When
    // the gutter has no room, tuck it just inside the object's top-left instead.
    const gutterLeft = rect.left - (READER_BTN_SIZE - 6);
    const left = gutterLeft >= 4 ? gutterLeft : Math.max(4, rect.left + 4);
    const top = Math.max(4, Math.min(rect.top + 2, window.innerHeight - READER_BTN_SIZE - 4));
    readerButton.style.display = "flex";
    readerButton.style.left = left + "px";
    readerButton.style.top = top + "px";
  }

  function showReaderAffordanceFor(id) {
    if (!readMode) return;
    cancelReaderHide();
    ensureReaderRuntime();
    readerHoverId = id;
    refreshReaderAffordance();
  }

  function cancelReaderHide() {
    if (readerHideTimer) {
      window.clearTimeout(readerHideTimer);
      readerHideTimer = 0;
    }
  }

  // Hide after a short grace period rather than immediately, so a pointer leaving
  // the object toward the (gutter) play button doesn't lose the button in transit.
  function scheduleReaderHide() {
    if (readerHideTimer || !readerHoverId) return;
    readerHideTimer = window.setTimeout(() => {
      readerHideTimer = 0;
      hideReaderAffordance();
    }, READER_HIDE_GRACE_MS);
  }

  function hideReaderAffordance() {
    cancelReaderHide();
    readerHoverId = null;
    if (readerButton) readerButton.style.display = "none";
    if (readerHoverOutline) readerHoverOutline.style.display = "none";
    if (readerPlayingOutline && !(readState === "playing" || readState === "loading" || readState === "paused")) {
      readerPlayingOutline.style.display = "none";
    }
  }

  // Re-render the play button icon + both outlines from the current hover + playback
  // state. Called on hover, on every read-state change, and on scroll/resize so the
  // fixed overlay tracks the object as the page moves.
  function refreshReaderAffordance() {
    if (!readerRuntimeReady) return;
    if (!readMode) {
      if (readerButton) readerButton.style.display = "none";
      if (readerHoverOutline) readerHoverOutline.style.display = "none";
      if (readerPlayingOutline) readerPlayingOutline.style.display = "none";
      return;
    }

    const playing = readState === "playing" || readState === "loading";
    const activeEntry = activeReadObjectId ? readObjects.get(activeReadObjectId) : null;
    if ((playing || readState === "paused") && activeEntry) {
      positionOutline(readerPlayingOutline, unionRectOf(activeEntry.roots));
    } else if (readerPlayingOutline) {
      readerPlayingOutline.style.display = "none";
    }

    const hoverEntry = readerHoverId ? readObjects.get(readerHoverId) : null;
    if (!hoverEntry) {
      if (readerButton) readerButton.style.display = "none";
      if (readerHoverOutline) readerHoverOutline.style.display = "none";
      return;
    }
    const hoverRect = unionRectOf(hoverEntry.roots);
    positionOutline(readerHoverOutline, hoverRect);
    positionReaderButton(hoverRect);
    if (readerButton) {
      const isActive = readerHoverId === activeReadObjectId && playing;
      readerButton.innerHTML = isActive ? READER_PAUSE_SVG : READER_PLAY_SVG;
      readerButton.setAttribute("aria-label", isActive ? "Pause" : "Play this section aloud");
    }
  }

  function scheduleReaderReposition() {
    if (!readMode || readerRepositionFrame) return;
    readerRepositionFrame = window.requestAnimationFrame(() => {
      readerRepositionFrame = 0;
      refreshReaderAffordance();
    });
  }

  // (Re)collect objects a beat after entering Read mode / after a mutation, letting
  // async renders (Mermaid, client JS) settle first.
  function scheduleReaderCollect() {
    if (readerCollectScheduled) return;
    readerCollectScheduled = true;
    const run = () => {
      readerCollectScheduled = false;
      if (!readMode && !readObjectsCollected) return;
      collectReadObjects();
      refreshReaderAffordance();
    };
    if (typeof window.requestAnimationFrame === "function") window.requestAnimationFrame(run);
    else window.setTimeout(run, 50);
  }

  function handleReaderHover(target) {
    // Over the play button/overlay (retargeted to the shadow host): keep it shown.
    if (isLavishUi(target)) {
      cancelReaderHide();
      return;
    }
    const id = objectIdAtPoint(target);
    if (!id) {
      // Over non-object space (e.g. the gutter between object and button): don't
      // hide immediately — give the pointer time to reach the button.
      scheduleReaderHide();
      return;
    }
    showReaderAffordanceFor(id);
  }

  // Assign timing to a single word as the alignment stream completes it. Timed
  // words form a contiguous prefix (the consumer emits indices in reading order),
  // which is exactly what findActiveWordIndex expects.
  function assignReadWordTiming(assignment) {
    const word = readWords[assignment.index];
    if (!word) return;
    word.startTime = assignment.startTime;
    word.endTime = assignment.endTime;
  }

  function clearReadWordTimings() {
    for (const word of readWords) {
      word.startTime = null;
      word.endTime = null;
    }
  }

  function clearReadHighlight() {
    for (const span of readWordSpans) span.classList.remove("lavish-read-active", "lavish-read-played");
    readLastActive = -1;
  }

  function maybeScrollReadWordIntoView(el) {
    // Don't fight a user who just scrolled the article themselves.
    if (Date.now() - readUserScrolledAt < 2000) return;
    const rect = el.getBoundingClientRect();
    const viewportHeight = window.innerHeight || document.documentElement.clientHeight || 0;
    if (!viewportHeight) return;
    if (rect.top < viewportHeight * 0.2 || rect.bottom > viewportHeight * 0.8) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }

  function syncReadHighlight() {
    if (!readWords.length || !readAudio) return;
    const idx = findActiveWordIndex(readWords, readAudio.currentTime || 0);
    if (idx === readLastActive) return;

    if (readLastActive >= 0 && readWordSpans[readLastActive]) {
      readWordSpans[readLastActive].classList.remove("lavish-read-active");
      readWordSpans[readLastActive].classList.add("lavish-read-played");
    }
    // Moved backwards (seek/rewind): strip "played" from everything past the new word.
    if (idx < readLastActive) {
      for (let i = idx; i < readWordSpans.length; i++) readWordSpans[i]?.classList.remove("lavish-read-played");
    }
    if (idx >= 0 && readWordSpans[idx]) {
      readWordSpans[idx].classList.add("lavish-read-active");
      readWordSpans[idx].classList.remove("lavish-read-played");
      maybeScrollReadWordIntoView(readWordSpans[idx]);
    }
    readLastActive = idx;
  }

  function base64ToBytes(base64) {
    const binary = atob(base64 || "");
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  function revokeReadAudioSrc() {
    if (readAudio && readAudio.src && readAudio.src.startsWith("blob:")) URL.revokeObjectURL(readAudio.src);
  }

  // --- Progressive (gapless) streaming playback via MediaSource ---------------
  // The chrome streams from ElevenLabs (with the key) and forwards { audioBase64,
  // alignment } chunks. We append audio to a MediaSource so playback can start on
  // the first chunk, and feed the alignment through the progressive consumer so a
  // word lights up as soon as its timing arrives.

  function readMseSupported() {
    return typeof MediaSource !== "undefined" && MediaSource.isTypeSupported?.("audio/mpeg");
  }

  // Serialize appendBuffer calls (a SourceBuffer rejects overlapping appends).
  function pumpReadBuffer() {
    if (readAppendInProgress || !readSourceBuffer || !readBufferQueue.length) return;
    if (readSourceBuffer.updating) return;
    const next = readBufferQueue.shift();
    readAppendInProgress = true;
    try {
      readSourceBuffer.appendBuffer(/** @type {BufferSource} */ (next));
    } catch {
      // A full/closed buffer throws synchronously; drop the chunk and keep going.
      readAppendInProgress = false;
    }
  }

  function teardownReadStream() {
    readStreamToken++;
    readStreaming = false;
    readPlaybackStarted = false;
    readStreamEnded = false;
    readAlignmentConsumer = null;
    readBufferQueue = [];
    readAppendInProgress = false;
    try {
      if (readMediaSource && readMediaSource.readyState === "open") readMediaSource.endOfStream();
    } catch {
      // endOfStream can throw if the source is already closing; ignore.
    }
    readMediaSource = null;
    readSourceBuffer = null;
    revokeReadAudioSrc();
    if (readAudio) readAudio.removeAttribute("src");
  }

  // Begin a fresh stream for `objectId`: point the engine at that object, reset word
  // timings + highlight, and wire up a MediaSource the chunks will feed. Playback
  // starts once the first audio chunk lands. streamBegin is authoritative for which
  // object is active, so a Play-all warm start (streamed from the chrome's prefetch
  // cache) targets the right object's spans without a prior prepare round-trip.
  function streamBeginReading(objectId) {
    ensureReadStyle();
    const audio = ensureReadAudio();
    if (objectId) setActiveReadObject(objectId);
    teardownReadStream();
    clearReadHighlight();
    clearReadWordTimings();
    readLastActive = -1;

    if (!readMseSupported()) {
      postReadState("error", { error: "This browser can't stream audio (MediaSource mp3 unsupported)." });
      return;
    }

    const token = ++readStreamToken;
    readStreaming = true;
    readStreamEnded = false;
    readPlaybackStarted = false;
    readAlignmentConsumer = createAlignmentConsumer();

    const mediaSource = new MediaSource();
    readMediaSource = mediaSource;
    revokeReadAudioSrc();
    audio.src = URL.createObjectURL(mediaSource);
    mediaSource.addEventListener(
      "sourceopen",
      () => {
        if (token !== readStreamToken || readMediaSource !== mediaSource) return;
        try {
          readSourceBuffer = mediaSource.addSourceBuffer("audio/mpeg");
        } catch (err) {
          postReadState("error", { error: readErrorMessage(err) });
          return;
        }
        readSourceBuffer.addEventListener("updateend", () => {
          readAppendInProgress = false;
          pumpReadBuffer();
          maybeEndReadStream();
        });
        pumpReadBuffer();
      },
      { once: true },
    );
    postReadState("loading");
  }

  function streamChunkReading(audioBase64, alignment) {
    if (!readStreaming) return;

    if (audioBase64) {
      readBufferQueue.push(base64ToBytes(audioBase64));
      pumpReadBuffer();
      if (!readPlaybackStarted && readAudio) {
        readPlaybackStarted = true;
        // Let the first append land, then play. Autoplay is best-effort.
        window.setTimeout(() => {
          if (readStreaming && readAudio) {
            readAudio.play().catch((err) => postReadState("error", { error: readErrorMessage(err) }));
          }
        }, 50);
      }
    }

    if (alignment && readAlignmentConsumer) {
      for (const assignment of readAlignmentConsumer.push(alignment)) assignReadWordTiming(assignment);
    }
  }

  function streamEndReading() {
    if (!readStreaming) return;
    readStreamEnded = true;
    if (readAlignmentConsumer) {
      for (const assignment of readAlignmentConsumer.flush()) assignReadWordTiming(assignment);
    }
    maybeEndReadStream();
  }

  // Slice boundary in the >10k intra-block fallback (report §6): the chrome fetched
  // one oversized object as several sequential ElevenLabs requests and concatenates
  // their mp3 + alignment into this one stream. Flushing the consumer here emits the
  // buffered last word of the finished slice at its correct reading-order index, so
  // the next slice's first character starts a fresh word instead of merging into it.
  // The consumer keeps its running word index, so no timings are lost or doubled.
  function flushReadSlice() {
    if (!readStreaming || !readAlignmentConsumer) return;
    for (const assignment of readAlignmentConsumer.flush()) assignReadWordTiming(assignment);
  }

  // Once the chrome has signalled end-of-stream and every queued chunk has been
  // appended, close the MediaSource so the audio gets a finite duration.
  function maybeEndReadStream() {
    if (!readStreamEnded || readAppendInProgress || readBufferQueue.length) return;
    if (readSourceBuffer && readSourceBuffer.updating) return;
    try {
      if (readMediaSource && readMediaSource.readyState === "open") readMediaSource.endOfStream();
    } catch {
      // Already closing; ignore.
    }
  }

  function streamErrorReading(message) {
    teardownReadStream();
    clearReadHighlight();
    postReadState("error", { error: String(message || "Read-aloud streaming failed.") });
  }

  function playReadAudio() {
    if (readAudio && readAudio.src) {
      readAudio.play().catch((err) => postReadState("error", { error: readErrorMessage(err) }));
    }
  }

  function readErrorMessage(err) {
    if (err && /** @type {any} */ (err).name === "NotAllowedError") {
      return "The browser blocked audio autoplay. Press play again to start.";
    }
    return err instanceof Error ? err.message : String(err);
  }

  function pauseReading() {
    if (readAudio && !readAudio.paused) readAudio.pause();
    else postReadState(readState === "playing" ? "paused" : readState);
  }

  function stopReading() {
    if (readAudio) {
      readAudio.pause();
      try {
        readAudio.currentTime = 0;
      } catch {
        // Some browsers reject currentTime before metadata loads; ignore.
      }
    }
    teardownReadStream();
    clearReadHighlight();
    postReadState("idle");
  }

  // Track user scrolling inside the iframe so auto-scroll-into-view backs off while
  // the reader is actively scrolling the article by hand.
  window.addEventListener("wheel", () => (readUserScrolledAt = Date.now()), { passive: true });
  window.addEventListener("touchmove", () => (readUserScrolledAt = Date.now()), { passive: true });

  /** @type {Window & { lavish?: unknown }} */ (window).lavish = {
    queuePrompt,
    sendQueuedPrompts,
    endSession,
    getQueuedPrompts: () => [],
    setStatus: (message) => parent.postMessage({ type: "lavish:status", message: String(message) }, "*"),
    snapshot,
  };

  window.addEventListener("message", (event) => {
    const msg = event.data || {};
    // Back-compat: a plain annotate on/off toggle maps onto the mode group.
    if (msg.type === "lavish:setAnnotationMode") setMode(msg.enabled ? "annotate" : "explore");
    if (msg.type === "lavish:setMode") setMode(String(msg.mode || "explore"));
    if (msg.type === "lavish:requestSnapshot") {
      parent.postMessage({ type: "lavish:snapshot", snapshot: snapshot() }, "*");
    }
    if (msg.type === "lavish:restoreScroll") {
      window.scrollTo(Number(msg.x) || 0, Number(msg.y) || 0);
    }
    if (msg.type === "lavish:read") {
      // The key never appears in any of these messages — the chrome does the
      // streaming ElevenLabs fetch and only ships audio + alignment chunks down.
      const objectId = msg.objectId ? String(msg.objectId) : "";
      if (msg.action === "prepare") prepareReadObject(objectId);
      else if (msg.action === "resolveText") resolveReadObjectText(objectId);
      else if (msg.action === "listObjects") collectReadObjects();
      else if (msg.action === "streamBegin") streamBeginReading(objectId || null);
      else if (msg.action === "streamChunk") streamChunkReading(String(msg.audioBase64 || ""), msg.alignment);
      else if (msg.action === "streamSlice") flushReadSlice();
      else if (msg.action === "streamEnd") streamEndReading();
      else if (msg.action === "streamError") streamErrorReading(msg.error);
      else if (msg.action === "play") playReadAudio();
      else if (msg.action === "pause") pauseReading();
      else if (msg.action === "stop") stopReading();
    }
  });

  // Report scroll position to the chrome so it can be restored across hot reloads.
  // The iframe is sandboxed without same-origin, so the chrome can't read scrollY directly.
  let scrollFrame = 0;
  window.addEventListener(
    "scroll",
    () => {
      if (scrollFrame) return;
      scrollFrame = window.requestAnimationFrame(() => {
        scrollFrame = 0;
        parent.postMessage({ type: "lavish:scroll", x: window.scrollX, y: window.scrollY }, "*");
      });
    },
    { passive: true },
  );

  document.addEventListener(
    "mouseover",
    (event) => {
      if (readMode) {
        handleReaderHover(event.target);
        return;
      }
      if (
        !annotationMode ||
        isLavishUi(event.target) ||
        isLavishAction(event.target) ||
        isInteractiveControl(event.target)
      )
        return;
      const target = annotationTargetEl(event.target);
      if (target === selected) return;
      if (hovered && hovered !== selected) clearHighlight(hovered);
      hovered = target;
      highlightElement(hovered);
    },
    true,
  );

  document.addEventListener(
    "mouseout",
    () => {
      if (hovered && hovered !== selected) {
        clearHighlight(hovered);
        hovered = null;
      }
    },
    true,
  );

  document.addEventListener(
    "mouseup",
    (event) => {
      if (
        !annotationMode ||
        isLavishUi(event.target) ||
        isLavishAction(event.target) ||
        isInteractiveControl(event.target)
      )
        return;

      const c = textSelectionContext(document.getSelection());
      if (!c) return;

      ignoreNextClick = true;
      showAnnotationCard(c.element, { context: c, range: c.range });
    },
    true,
  );

  document.addEventListener(
    "click",
    (event) => {
      if (
        !annotationMode ||
        isLavishUi(event.target) ||
        isLavishAction(event.target) ||
        isInteractiveControl(event.target)
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      if (ignoreNextClick) {
        ignoreNextClick = false;
        return;
      }
      showAnnotationCard(event.target);
    },
    true,
  );

  setAnnotationMode(annotationMode);
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", startLayoutAudit, { once: true });
  } else {
    startLayoutAudit();
  }

  // Mermaid renders asynchronously (and can re-render on theme/resize), so we
  // enhance on load, again shortly after, and whenever the DOM adds new SVGs.
  enhanceMermaid();
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", enhanceMermaid, { once: true });
  }
  const mermaidObserver = new MutationObserver(() => {
    scheduleMermaidEnhance();
    // Re-detect reader objects (and re-tokenize changed ones) when the article DOM
    // changes, but ignore our own runtime nodes so word-wrapping never loops.
    if (readObjectsCollected) scheduleReaderCollect();
  });
  mermaidObserver.observe(document.documentElement, { childList: true, subtree: true });
}
