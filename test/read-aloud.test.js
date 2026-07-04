import assert from "node:assert/strict";
import test from "node:test";

import {
  buildSpeechText,
  createAlignmentConsumer,
  findActiveWordIndex,
  mapAlignmentToWordTimings,
  splitSpeechForRequests,
  splitTextRuns,
} from "../src/read-aloud.js";

// --- splitTextRuns -----------------------------------------------------------

test("splitTextRuns separates word runs from whitespace runs in order", () => {
  const runs = splitTextRuns("Hello,  world\nagain");
  assert.deepEqual(runs, [
    { text: "Hello,", isWord: true },
    { text: "  ", isWord: false },
    { text: "world", isWord: true },
    { text: "\n", isWord: false },
    { text: "again", isWord: true },
  ]);
});

test("splitTextRuns keeps punctuation attached to its word", () => {
  const runs = splitTextRuns("end. Next!");
  assert.deepEqual(
    runs.filter((r) => r.isWord).map((r) => r.text),
    ["end.", "Next!"],
  );
});

test("splitTextRuns handles empty and whitespace-only input", () => {
  assert.deepEqual(splitTextRuns(""), []);
  assert.deepEqual(splitTextRuns("   \n\t"), [{ text: "   \n\t", isWord: false }]);
  assert.deepEqual(splitTextRuns(/** @type {any} */ (null)), []);
});

// --- buildSpeechText ---------------------------------------------------------

test("buildSpeechText joins the word list with single spaces", () => {
  const words = [{ text: "The" }, { text: "quick" }, { text: "fox." }];
  assert.equal(buildSpeechText(/** @type {any} */ (words)), "The quick fox.");
});

test("buildSpeechText round-trips through the alignment mapping 1:1", () => {
  // The whole point of the single-space join: the character alignment splits back
  // into exactly the original words, in order.
  const words = [{ text: "Alpha" }, { text: "beta," }, { text: "gamma" }];
  const speech = buildSpeechText(/** @type {any} */ (words));
  const alignment = fakeAlignment(speech);
  const timings = mapAlignmentToWordTimings(alignment, words.length);
  assert.equal(timings.length, words.length);
});

// --- mapAlignmentToWordTimings ----------------------------------------------

test("mapAlignmentToWordTimings assigns first-char start and last-char end per word", () => {
  // "Hi bye" — H(0-1) i(1-2) ' '(2-3) b(3-4) y(4-5) e(5-6)
  const alignment = {
    characters: ["H", "i", " ", "b", "y", "e"],
    character_start_times_seconds: [0, 1, 2, 3, 4, 5],
    character_end_times_seconds: [1, 2, 3, 4, 5, 6],
  };
  const timings = mapAlignmentToWordTimings(alignment, 2);
  assert.deepEqual(timings, [
    { startTime: 0, endTime: 2 },
    { startTime: 3, endTime: 6 },
  ]);
});

test("mapAlignmentToWordTimings treats runs of whitespace as one boundary", () => {
  const alignment = fakeAlignment("a  b");
  const timings = mapAlignmentToWordTimings(alignment, 2);
  assert.equal(timings.length, 2);
  assert.equal(timings[0].startTime, 0);
  assert.equal(timings[1].startTime, 3); // 'a'(0) ' '(1) ' '(2) 'b'(3)
});

test("mapAlignmentToWordTimings caps output at wordCount", () => {
  const alignment = fakeAlignment("one two three four");
  assert.equal(mapAlignmentToWordTimings(alignment, 2).length, 2);
});

test("mapAlignmentToWordTimings flushes a trailing word with no closing whitespace", () => {
  const timings = mapAlignmentToWordTimings(fakeAlignment("solo"), 1);
  assert.deepEqual(timings, [{ startTime: 0, endTime: 4 }]);
});

test("mapAlignmentToWordTimings tolerates empty or missing alignment", () => {
  assert.deepEqual(mapAlignmentToWordTimings(null, 5), []);
  assert.deepEqual(mapAlignmentToWordTimings({}, 5), []);
  assert.deepEqual(mapAlignmentToWordTimings({ characters: [] }, 5), []);
});

// --- createAlignmentConsumer (streaming) -------------------------------------

test("createAlignmentConsumer emits words completed by each pushed chunk", () => {
  const consumer = createAlignmentConsumer();
  // "Hi bye" split so the space that closes "Hi" is in chunk 1.
  const chunk1 = {
    characters: ["H", "i", " "],
    character_start_times_seconds: [0, 1, 2],
    character_end_times_seconds: [1, 2, 3],
  };
  const chunk2 = {
    characters: ["b", "y", "e"],
    character_start_times_seconds: [3, 4, 5],
    character_end_times_seconds: [4, 5, 6],
  };
  assert.deepEqual(consumer.push(chunk1), [{ index: 0, startTime: 0, endTime: 2 }]);
  assert.deepEqual(consumer.push(chunk2), []); // "bye" not yet closed by whitespace
  assert.deepEqual(consumer.flush(), [{ index: 1, startTime: 3, endTime: 6 }]);
});

test("createAlignmentConsumer carries a partial word across a mid-word chunk boundary", () => {
  const consumer = createAlignmentConsumer();
  // "rested" split as "res" | "ted " — start comes from chunk 1, end from chunk 2.
  const chunk1 = {
    characters: ["r", "e", "s"],
    character_start_times_seconds: [10, 11, 12],
    character_end_times_seconds: [11, 12, 13],
  };
  const chunk2 = {
    characters: ["t", "e", "d", " "],
    character_start_times_seconds: [13, 14, 15, 16],
    character_end_times_seconds: [14, 15, 16, 17],
  };
  assert.deepEqual(consumer.push(chunk1), []);
  assert.deepEqual(consumer.push(chunk2), [{ index: 0, startTime: 10, endTime: 16 }]);
});

test("streaming any chunk split yields the same word timings as one-shot mapping", () => {
  const speech = "Reader Test The quick brown fox jumps. Then it rested under a tree.";
  const full = fakeAlignment(speech);
  const oneShot = mapAlignmentToWordTimings(full, 13);

  // Split the character stream at several arbitrary boundaries (including mid-word).
  for (const cut of [1, 5, 12, 20, 33, 50]) {
    const consumer = createAlignmentConsumer();
    const streamed = [
      ...consumer.push(sliceAlignment(full, 0, cut)),
      ...consumer.push(sliceAlignment(full, cut, full.characters.length)),
      ...consumer.flush(),
    ].map((a) => ({ startTime: a.startTime, endTime: a.endTime }));
    assert.deepEqual(streamed, oneShot, `split at ${cut} should match one-shot`);
  }
});

test("createAlignmentConsumer assigns strictly increasing reading-order indices", () => {
  const consumer = createAlignmentConsumer();
  const all = [...consumer.push(fakeAlignment("one two three")), ...consumer.flush()];
  assert.deepEqual(
    all.map((a) => a.index),
    [0, 1, 2],
  );
});

// --- findActiveWordIndex -----------------------------------------------------

const timedWords = [
  { text: "a", startTime: 0, endTime: 1 },
  { text: "b", startTime: 1, endTime: 2 },
  { text: "c", startTime: 2, endTime: 3 },
];

test("findActiveWordIndex locates the covering word", () => {
  assert.equal(findActiveWordIndex(timedWords, 0.5), 0);
  assert.equal(findActiveWordIndex(timedWords, 1.5), 1);
  assert.equal(findActiveWordIndex(timedWords, 2.5), 2);
});

test("findActiveWordIndex clamps past-the-end and gap times to the last timed word", () => {
  assert.equal(findActiveWordIndex(timedWords, 99), 2);
});

test("findActiveWordIndex returns -1 when no word has timing yet", () => {
  const pending = [
    { text: "a", startTime: null, endTime: null },
    { text: "b", startTime: null, endTime: null },
  ];
  assert.equal(findActiveWordIndex(pending, 1), -1);
  assert.equal(findActiveWordIndex([], 1), -1);
});

test("findActiveWordIndex ignores untimed trailing words", () => {
  const partial = [
    { text: "a", startTime: 0, endTime: 1 },
    { text: "b", startTime: 1, endTime: 2 },
    { text: "c", startTime: null, endTime: null },
  ];
  // Only the first two are timed; a time past them clamps to the last timed word.
  assert.equal(findActiveWordIndex(partial, 5), 1);
});

// --- splitSpeechForRequests --------------------------------------------------

test("splitSpeechForRequests returns text as a single slice when under the limit", () => {
  assert.deepEqual(splitSpeechForRequests("hello world", 10000), ["hello world"]);
});

test("splitSpeechForRequests returns [] for empty/whitespace input", () => {
  assert.deepEqual(splitSpeechForRequests("", 10000), []);
  assert.deepEqual(splitSpeechForRequests("   ", 10000), []);
});

test("splitSpeechForRequests splits an oversized block into under-limit slices", () => {
  const sentence = "This is a sentence. ";
  const text = sentence.repeat(60).trim(); // 60 sentences, well over a small limit
  const slices = splitSpeechForRequests(text, 100);
  assert.ok(slices.length > 1, "should split into multiple slices");
  for (const slice of slices) assert.ok(slice.length <= 100, `slice too long: ${slice.length}`);
});

test("splitSpeechForRequests never splits a word across slices", () => {
  const words = Array.from({ length: 500 }, (_, i) => `word${i}`).join(" ");
  const slices = splitSpeechForRequests(words, 120);
  // Rejoining slices with single spaces must reproduce the original word list 1:1.
  assert.equal(slices.join(" ").split(/\s+/).join(" "), words);
  for (const slice of slices) assert.ok(!/\s{2,}/.test(slice) && slice === slice.trim());
});

test("splitSpeechForRequests prefers sentence boundaries", () => {
  const text = "Alpha beta gamma delta. Epsilon zeta eta theta. Iota kappa lambda mu.";
  const slices = splitSpeechForRequests(text, 30);
  // Each non-final slice should end at a sentence terminator when one fits.
  assert.ok(slices.length >= 2);
  assert.match(slices[0], /[.!?]$/);
});

test("splitSpeechForRequests hard-splits a single token longer than the limit", () => {
  const giant = "x".repeat(50);
  const slices = splitSpeechForRequests(giant, 20);
  assert.ok(slices.length >= 3);
  for (const slice of slices) assert.ok(slice.length <= 20);
});

// Build a synthetic ElevenLabs alignment for `text`: one time unit per character,
// start = index, end = index + 1. Whitespace characters get times too (ignored by
// the mapper) so the arrays stay the same length as `characters`.
/**
 * @param {string} text
 */
function fakeAlignment(text) {
  const characters = [...text];
  return {
    characters,
    character_start_times_seconds: characters.map((_, i) => i),
    character_end_times_seconds: characters.map((_, i) => i + 1),
  };
}

// Slice an alignment into [from, to) — simulates one streamed chunk of the whole.
/**
 * @param {ReturnType<typeof fakeAlignment>} alignment
 * @param {number} from
 * @param {number} to
 */
function sliceAlignment(alignment, from, to) {
  return {
    characters: alignment.characters.slice(from, to),
    character_start_times_seconds: alignment.character_start_times_seconds.slice(from, to),
    character_end_times_seconds: alignment.character_end_times_seconds.slice(from, to),
  };
}
