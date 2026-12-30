import { strict as assert } from "node:assert";
import test from "node:test";
import {
  activeCues, activeHighlight, adjustCue, newCueTimes, replaceCue, restyleTrack, subtitleOpacity,
} from "../src/subtitles.ts";

const cue = { id: "one", startSec: 2, endSec: 5, text: "Line one\nLine two" };
const next = { ...cue, id: "two", startSec: 5, endSec: 7 };
const track = { style: { preset: "cinematic" }, cues: [cue, next] };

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
  const style = { preset: "retro" };
  const edited = replaceCue(track, { ...next, style });
  assert.equal(edited.cues[0], cue);
  assert.equal(edited.cues[1].style, style);
  assert.equal(next.style, undefined);
  assert.deepEqual(restyleTrack(edited, style), { ...track, style });
  assert.deepEqual(replaceCue(track, { ...next, startSec: 1 }).cues.map(c => c.id), ["two", "one"]);
});

test("fade follows the catalog duration and short cues meet at full opacity", () => {
  const style = { opacity: 0.8, animation: "fade" };
  assert.equal(subtitleOpacity(cue, style, 2, 0.2), 0);
  assert.equal(subtitleOpacity(cue, style, 3, 0.2), 0.8);
  assert.ok(Math.abs(subtitleOpacity(cue, style, 4.9, 0.2) - 0.4) < 1e-6);
  assert.equal(subtitleOpacity({ ...cue, endSec: 2.25 }, style, 2.125, 1), 0.8);
});

test("sample Rust UTF-16 ranges at word boundaries without trimming or splitting graphemes", () => {
  const text = " 你👩‍🏫好 ";
  const ranges = [[1, 2], [2, 7], [7, 8]];
  const line = { text, startSec: 0.1, endSec: 0.4 };
  const word = time => text.slice(...activeHighlight(line, time, ranges, 1e-9));
  assert.equal(word(0.1), "你");
  assert.equal(word(0.2), "👩‍🏫");
  assert.equal(word(0.29999), "👩‍🏫");
  assert.equal(word(0.3), "好");
  assert.equal(activeHighlight(line, 0.4, ranges, 1e-9), undefined);
  assert.equal(activeHighlight(line, 0.2, [], 1e-9), undefined);
});

import { separateTracks, captionSampler, projectSubtitleEdit } from "../src/subtitleTracks.ts";
import { TimelineIndex } from "../src/timelineWindow.ts";

test("CC follows language order and draft identity without rebuilding the overlay on ticks", () => {
  const ja = { style: { preset: "japanese" }, cues: [{ ...cue, text: "こんにちは", endSec: 4 }] };
  const input = { ...track, language: "en", translations: { ja } };
  const { original, tracks } = separateTracks(input);
  assert.equal(original, "en");
  assert.equal(tracks.en.translations, undefined);
  const lane = new TimelineIndex(track.cues);
  const both = captionSampler(tracks, ["en","ja"], "en", lane);
  assert.equal(both(2, null).text, cue.text + "\nこんにちは");
  assert.deepEqual(both(2, null).cues.map(c => c.id), ["ja:one","en:one"]);
  assert.equal(both(2.01, null), both(3, null));
  assert.equal(both(2, null).cues[0].style, ja.style);
  assert.equal(both(2, { ...cue, text: "Draft" }).text, "Draft\nこんにちは");
  assert.equal(both(4, null).text, cue.text);
  assert.equal(captionSampler(tracks, null, "en", lane)(2, null).text, null);
  assert.equal(captionSampler(tracks, ["ja","en"], "en", lane)(2, null).text, "こんにちは\n" + cue.text);
  assert.equal(input.cues[0], cue);
});

test("S1 optimistic edits preserve other languages and legacy tracks stay unlabelled", () => {
  assert.equal(separateTracks(track).original, "und");
  const labelled = projectSubtitleEdit(track,{ op: "subtitlePrimaryLanguage",language:"en" });
  const added = projectSubtitleEdit(labelled,{ op: "subtitleLanguage",language:"ja",subtitles:track });
  const updated = projectSubtitleEdit(added,{ op:"subtitles",subtitles:{ ...track,cues:[] } });
  assert.equal(updated.translations.ja,track);
  assert.equal(updated.language,"en");
  assert.deepEqual(updated.cues,[]);
  assert.equal(projectSubtitleEdit(updated,{ op:"subtitleLanguage",language:"ja",subtitles:null }).translations.ja,undefined);
  assert.equal(added.translations.ja,track);
});
