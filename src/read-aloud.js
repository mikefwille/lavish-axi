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

// Progressive alignment accumulator — the streaming core. ElevenLabs' streaming
// endpoint delivers the character-level alignment in chunks, and a single word can
// straddle two chunks (its first characters arrive in one, the rest in the next).
// This is the reference player's `consumeAlignment` logic (the `alignBuf` /
// `nextWordIdx` partial-word accumulator) as a pure, stateful factory: feed it each
// chunk's alignment with `push()`, and it returns the words *completed by that
// chunk* as `{ index, startTime, endTime }` (index = the word's position in reading
// order), carrying any partial trailing word across to the next `push()`. Call
// `flush()` once the stream ends to emit a final word that had no trailing
// whitespace. Word boundary = any whitespace character; a word's start is its first
// character's start time and its end is its last character's end time.
/**
 * @typedef {{ index: number, startTime: number, endTime: number }} WordAssignment
 * @returns {{ push: (alignment: (ElevenLabsAlignment | null | undefined)) => WordAssignment[], flush: () => WordAssignment[] }}
 */
export function createAlignmentConsumer() {
  let buffered = false;
  let start = 0;
  let lastEnd = 0;
  let nextIndex = 0;

  function push(alignment) {
    const chars = (alignment && alignment.characters) || [];
    const starts = (alignment && alignment.character_start_times_seconds) || [];
    const ends = (alignment && alignment.character_end_times_seconds) || [];
    /** @type {WordAssignment[]} */
    const assignments = [];
    for (let i = 0; i < chars.length; i++) {
      const char = chars[i];
      if (/\s/.test(char)) {
        if (buffered) {
          assignments.push({ index: nextIndex++, startTime: start, endTime: lastEnd });
          buffered = false;
        }
      } else {
        if (!buffered) {
          buffered = true;
          start = Number(starts[i]) || 0;
        }
        lastEnd = Number(ends[i]) || lastEnd;
      }
    }
    return assignments;
  }

  function flush() {
    if (!buffered) return [];
    buffered = false;
    return [{ index: nextIndex++, startTime: start, endTime: lastEnd }];
  }

  return { push, flush };
}

// Assign a {startTime, endTime} to each word, in order, from a complete alignment.
// Thin single-shot wrapper over `createAlignmentConsumer` (push the whole alignment,
// then flush) so the streaming and non-streaming paths share one algorithm.
//
// `wordCount` caps the output so a longer-than-expected alignment can never
// produce more timings than there are word spans to receive them.
/**
 * @param {ElevenLabsAlignment | null | undefined} alignment
 * @param {number} wordCount
 * @returns {WordTiming[]}
 */
export function mapAlignmentToWordTimings(alignment, wordCount) {
  const limit = Number.isFinite(wordCount) ? Math.max(0, Math.floor(wordCount)) : Infinity;
  const consumer = createAlignmentConsumer();
  /** @type {WordTiming[]} */
  const timings = [];
  for (const assignment of [...consumer.push(alignment), ...consumer.flush()]) {
    if (timings.length < limit) timings.push({ startTime: assignment.startTime, endTime: assignment.endTime });
  }
  return timings;
}

// Split one oversized block's speech text into ordered sub-request slices that
// each fit under ElevenLabs' per-request character ceiling (report §6). This is
// the ONLY place intra-block chunking is ever forced, and only for a single block
// whose own text exceeds `maxChars` (~10k) — the common per-object path always
// sends one request. Each slice is a whole-word, whole-sentence-where-possible
// prefix: we prefer to break right after a sentence terminator (`.`/`!`/`?`
// followed by whitespace), fall back to the last whitespace boundary before the
// limit, and only hard-split mid-word when a single "word" is itself longer than
// the limit (pathological). Slices never share a word, so concatenating their
// returned character alignments — flushing the word accumulator at each slice
// boundary — reproduces the block's word list 1:1 (see the SDK's slice-boundary
// flush). `text` is the single-space-joined speech string from `buildSpeechText`.
/**
 * @param {string} text
 * @param {number} maxChars
 * @returns {string[]}
 */
export function splitSpeechForRequests(text, maxChars = 10000) {
  const source = text == null ? "" : String(text);
  const limit = Number.isFinite(maxChars) && maxChars > 0 ? Math.floor(maxChars) : 10000;
  if (source.length <= limit) return source.trim() ? [source.trim()] : [];

  /** @type {string[]} */
  const slices = [];
  let rest = source;
  while (rest.length > limit) {
    const window = rest.slice(0, limit + 1);
    // Prefer a sentence boundary: the last terminator that is followed by
    // whitespace within the window (so we cut between sentences, not mid-word).
    let cut = -1;
    const sentenceRe = /[.!?…]["')\]]?\s/g;
    let match;
    while ((match = sentenceRe.exec(window)) !== null) cut = match.index + match[0].length - 1;
    // Fall back to the last whitespace run before the limit.
    if (cut <= 0) cut = window.slice(0, limit).lastIndexOf(" ");
    // Pathological single token longer than the limit: hard-split at the limit.
    if (cut <= 0) cut = limit;
    const head = rest.slice(0, cut).trim();
    if (head) slices.push(head);
    rest = rest.slice(cut).replace(/^\s+/, "");
  }
  const tail = rest.trim();
  if (tail) slices.push(tail);
  return slices;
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
