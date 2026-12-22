import { strict as assert } from "node:assert";
import test from "node:test";
import {
  activeCues, adjustCue, cinematic, highlightParts, newCueTimes, presets, replaceCue, restyleTrack, subtitleOpacity,
} from "../src/subtitles.ts";

const cue = { id: "one", startSec: 2, endSec: 5, text: "Line one\nLine two" };
const next = { ...cue, id: "two", startSec: 5, endSec: 7 };
const track = { style: cinematic, cues: [cue, next] };

test("S1 uses half-open intervals, including overlaps and adjacent captions", () => {
  assert.deepEqual(activeCues(track.cues, 1.9), []);
  assert.deepEqual(activeCues(track.cues, 2), [cue]);
  assert.deepEqual(activeCues(track.cues, 5), [next]);
  const overlap = { ...next, startSec: 3 };
  assert.deepEqual(activeCues([cue, overlap], 4), [cue, overlap]);
});

test("S1 drags preserve duration and trims stay inside the cut", () => {
  assert.deepEqual(adjustCue(cue, "move", -20, 9), { ...cue, startSec: 0, endSec: 3 });
  assert.deepEqual(adjustCue(cue, "move", 20, 9), { ...cue, startSec: 6, endSec: 9 });
  assert.equal(adjustCue(cue, "start", 8, 9).startSec, 4.95);
  assert.equal(adjustCue(cue, "end", -10, 9).endSec, 2.05);
  assert.deepEqual(adjustCue(next, "move", -2, 4), { ...next, startSec: 2, endSec: 4 });
  assert.deepEqual(newCueTimes(track, 1, 8), { startSec: 1, endSec: 2 });
  assert.deepEqual(newCueTimes(track, 10, 8), { startSec: 6, endSec: 8 });
});

test("editing a cue and applying a preset across S1 keep text and timing intact", () => {
  const style = presets[1].style;
  const edited = replaceCue(track, { ...next, style });
  assert.equal(edited.cues[0], cue);
  assert.equal(edited.cues[1].style, style);
  assert.equal(next.style, undefined);
  assert.deepEqual(restyleTrack(edited, style), { ...track, style });
  assert.deepEqual(replaceCue(track, { ...next, startSec: 1 }).cues.map(c => c.id), ["two", "one"]);
});

test("fade follows media time while word highlighting preserves whitespace and graphemes", () => {
  const style = { ...cinematic, opacity: 0.8, animation: "fade" };
  assert.equal(subtitleOpacity(cue, style, 2), 0);
  assert.equal(subtitleOpacity(cue, style, 3), 0.8);
  assert.ok(Math.abs(subtitleOpacity(cue, style, 4.9) - 0.4) < 1e-6);
  assert.deepEqual(highlightParts("One  two\nthree"), ["One", "  ", "two", "\n", "three"]);
  assert.deepEqual(highlightParts("你好👋🏾"), ["你", "好", "👋🏾"]);
});
