import assert from "node:assert/strict";
import test from "node:test";

import { buildSpeechText, findActiveWordIndex, mapAlignmentToWordTimings, splitTextRuns } from "../src/read-aloud.js";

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
