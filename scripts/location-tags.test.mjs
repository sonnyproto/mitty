import { strict as assert } from "node:assert";
import test from "node:test";
import { assignedEpisodes, matchLibrary, UNTAGGED } from "../src/library.ts";

const structure = {
  characters: ["Park"], props: ["Park sign"], locations: ["Park", "Old Park", "Cafe", "Broken", "constructor"],
};
const tags = {
  assignments: { Park: ["ep-01", "ep-02"], "Old Park": ["ep-01"] },
  errors: { Broken: "Unreadable tag file" },
};
const filter = (episode, text = "") => matchLibrary(structure, text, null, episode, tags);

test("episode filtering respects multiple assignments and searches only matching locations", () => {
  assert.deepEqual(filter("ep-01"), { characters: [], locations: ["Park", "Old Park"], props: [] });
  assert.deepEqual(filter("ep-02").locations, ["Park"]);
  assert.deepEqual(filter("ep-03").locations, []);
  assert.deepEqual(filter("ep-01", "PAR old").locations, ["Old Park"]);
  assert.deepEqual(filter("ep-02", "old").locations, []);
});

test("untagged includes sparse assignments without treating read errors or inherited keys as tags", () => {
  assert.deepEqual(assignedEpisodes(tags, "constructor"), []);
  assert.deepEqual(filter(UNTAGGED).locations, ["Cafe", "constructor"]);
  assert.deepEqual(filter(UNTAGGED, "afe").locations, ["Cafe"]);
});

test("clearing the episode filter restores all types without changing the source list", () => {
  assert.deepEqual(filter("", "park"), { characters: ["Park"], locations: ["Park", "Old Park"], props: ["Park sign"] });
  assert.deepEqual(matchLibrary(structure, "", "location", "", tags).locations, structure.locations);
});
