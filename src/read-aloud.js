// Pure, DOM-independent helpers for the "read aloud" feature. Mirrors the
// mermaid-node.js contract: the injected artifact SDK ships these to the browser
// by serializing each one with `.toString()` (see `createSdkJs`), which drops the
// surrounding module scope — so a helper may reference only its own arguments,
// browser globals, or its sibling exports from this module. `createSdkJs`
// re-declares every export here as a same-scope `const` before invoking the SDK,
// so cross-helper calls resolve in the browser exactly as they do here; never
// close over anything else.
//
// Keeping the word-tokenization and alignment→word-timing logic here (instead of
// inside the `createArtifactSdk` closure) lets us unit test it directly with no
// DOM, no network, and no ElevenLabs key. The DOM walk that turns rendered text
// nodes into per-word spans stays in the SDK because it needs a real document;
// it delegates the per-text-node split to `splitTextRuns` from this module.

/**
 * @typedef {{ text: string, isWord: boolean }} TextRun
 * @typedef {{ text: string, startTime: (number|null), endTime: (number|null) }} ReadWord
 * @typedef {{ startTime: number, endTime: number }} WordTiming
 * @typedef {{
 *   characters?: string[],
 *   character_start_times_seconds?: number[],
 *   character_end_times_seconds?: number[],
 * }} ElevenLabsAlignment
 */

// Split one text node's string into an ordered list of runs. Each run is either a
// whitespace run (`isWord: false`) or a non-whitespace "word" run (`isWord: true`).
// This is the same `/(\s+)|(\S+)/g` tokenization the reference TTS player uses, so
// each word run becomes exactly one highlightable span and one ElevenLabs word.
/**
 * @param {string} text
 * @returns {TextRun[]}
 */
export function splitTextRuns(text) {
  /** @type {TextRun[]} */
  const runs = [];
  const source = text == null ? "" : String(text);
  const re = /(\s+)|(\S+)/g;
  /** @type {RegExpExecArray | null} */
  let match;
  while ((match = re.exec(source)) !== null) {
    if (match[1] !== undefined) runs.push({ text: match[1], isWord: false });
    else runs.push({ text: match[2], isWord: true });
  }
  return runs;
}

// Build the exact text string sent to ElevenLabs from the ordered word list.
// Words are joined with a single space so every word is separated by exactly one
// whitespace character. That keeps the returned character-level alignment in
// lock-step with the word list: walking the alignment and splitting on whitespace
// yields the words back in the same order, 1:1. (Preserving original paragraph
// spacing/prosody is a deliberate deferral — single-space join is what makes the
// mapping robust.)
/**
 * @param {ReadWord[]} words
 * @returns {string}
 */
export function buildSpeechText(words) {
  return (Array.isArray(words) ? words : []).map((word) => (word && word.text ? String(word.text) : "")).join(" ");
}

// Walk ElevenLabs' character-level alignment and assign a {startTime, endTime} to
// each word, in order. A word boundary is any whitespace character; each word's
// start is the start time of its first character and its end is the end time of
// its last character — exactly the reference player's `consumeAlignment` logic,
// but as a single pure pass over the full (non-streaming) alignment.
//
// `wordCount` caps the output so a longer-than-expected alignment can never
// produce more timings than there are word spans to receive them.
/**
 * @param {ElevenLabsAlignment | null | undefined} alignment
 * @param {number} wordCount
 * @returns {WordTiming[]}
 */
export function mapAlignmentToWordTimings(alignment, wordCount) {
  const chars = (alignment && alignment.characters) || [];
  const starts = (alignment && alignment.character_start_times_seconds) || [];
  const ends = (alignment && alignment.character_end_times_seconds) || [];
  const limit = Number.isFinite(wordCount) ? Math.max(0, Math.floor(wordCount)) : Infinity;

  /** @type {WordTiming[]} */
  const timings = [];
  let buffered = false;
  /** @type {number} */
  let start = 0;
  /** @type {number} */
  let lastEnd = 0;

  function flush() {
    if (!buffered) return;
    buffered = false;
    if (timings.length < limit) timings.push({ startTime: start, endTime: lastEnd });
  }

  for (let i = 0; i < chars.length; i++) {
    const char = chars[i];
    if (/\s/.test(char)) {
      flush();
    } else {
      if (!buffered) {
        buffered = true;
        start = Number(starts[i]) || 0;
      }
      lastEnd = Number(ends[i]) || lastEnd;
    }
  }
  flush();
  return timings;
}

// Find the word that should be highlighted at playback time `t`. Assumes the
// words carry ascending, non-overlapping [startTime, endTime] ranges (as
// ElevenLabs alignment produces). Untimed trailing words (startTime === null) are
// excluded from the search. Returns -1 when nothing is timed yet, otherwise the
// index of the covering word, clamped to the last timed word when `t` falls in a
// gap or past the end.
/**
 * @param {ReadWord[]} words
 * @param {number} t
 * @returns {number}
 */
export function findActiveWordIndex(words, t) {
  const list = Array.isArray(words) ? words : [];
  let timedCount = 0;
  while (timedCount < list.length && list[timedCount] && list[timedCount].startTime != null) timedCount++;
  if (timedCount === 0) return -1;

  const time = Number(t) || 0;
  let lo = 0;
  let hi = timedCount - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const word = list[mid];
    if (Number(word.endTime) < time) lo = mid + 1;
    else if (Number(word.startTime) > time) hi = mid - 1;
    else return mid;
  }
  return Math.max(0, Math.min(lo - 1, timedCount - 1));
}
