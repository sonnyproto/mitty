import { strict as assert } from "node:assert";
import test from "node:test";
import { IdeasSession } from "../src/ideas/session.ts";

const board = (name = "Inbox") => ({ id: "inbox", name, cards: [], links: [], strokes: [] });
const view = (revision, name) => ({ revision, boards: [board(name)] });

function fixture() {
  let disk = view("original");
  const writes = [];
  const session = new IdeasSession({
    load: async () => structuredClone(disk),
    save: async (boards, revision) => {
      if (revision !== disk.revision) throw new Error("revision conflict");
      writes.push(revision);
      return disk = { revision: "r" + writes.length, boards: structuredClone(boards) };
    },
  });
  return { session, writes, disk: () => disk, replace: next => { disk = next; } };
}

test("opening Ideas in an older project and undoing a draft before save create no files", async () => {
  const { session, writes } = fixture();
  let count = 0;
  const unsubscribe = session.subscribe(() => count++);
  assert.equal(session.snapshot().loading, true);
  session.edit([board("early")]);
  await session.refresh();
  const initial = session.snapshot();
  assert.equal(initial.loading, false);
  assert.equal(initial.boards[0].name, "Inbox");
  session.edit([...initial.boards]);
  await session.refresh();
  assert.equal(session.snapshot(), initial);
  assert.equal(count, 1);
  unsubscribe();
  session.edit([board("a draft")]);
  session.undo();
  await session.flush();
  assert.equal(count, 1);
  assert.equal(session.snapshot().boards, initial.boards);
  assert.equal(session.snapshot().dirty, false);
  assert.deepEqual(writes, []);
});

test("typed notes group by field and time, gestures stay separate, undo branches drop redo", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 0 });
  const { session } = fixture();
  await session.refresh();
  session.edit([board("B")], "name");
  session.edit([board("BC")], "name");
  t.mock.timers.tick(1100);
  session.edit([board("BCD")], "name");
  const notes = [{ ...board("BCD"), cards: [{ id: "one", text: "idea" }] }];
  session.edit(notes, "card.one.text");
  session.edit([{ ...notes[0], strokes: [{ id: "ink", points: [[1, 2], [3, 4]] }] }]);
  session.undo();
  assert.equal(session.snapshot().boards, notes);
  session.undo();
  assert.deepEqual(session.snapshot().boards, [board("BCD")]);
  session.undo();
  assert.deepEqual(session.snapshot().boards, [board("BC")]);
  session.undo();
  assert.equal(session.snapshot().canUndo, false);
  session.redo();
  assert.deepEqual(session.snapshot().boards, [board("BC")]);
  session.edit([board("Other")]);
  assert.equal(session.snapshot().canRedo, false);
  await session.flush();
});

test("history retains up to 100 edits across all boards in this session", async () => {
  const { session } = fixture();
  await session.refresh();
  for (let i = 1; i <= 107; i++) session.edit([board(), { ...board(String(i)), id: "second" }]);
  await session.flush();
  for (let i = 0; i < 101; i++) session.undo();
  assert.deepEqual(session.snapshot().boards.map(b => b.name), ["Inbox", "7"]);
  assert.equal(session.snapshot().canUndo, false);
  assert.equal(session.snapshot().canRedo, true);
  await session.flush();
});

test("autosave coalesces input, preserves immutable references and ignores watcher echoes", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { session, writes, disk } = fixture();
  await session.refresh();
  session.edit([board("A")]);
  t.mock.timers.tick(220);
  const next = [board("B")];
  session.edit(next);
  t.mock.timers.tick(220);
  assert.deepEqual(writes, []);
  t.mock.timers.tick(230);
  assert.deepEqual(writes, ["original"]);
  await session.refresh();
  assert.deepEqual(disk().boards, next);
  assert.equal(session.snapshot().boards, next);
  assert.equal(session.snapshot().canUndo, true);
  assert.equal(session.snapshot().dirty, false);
});

test("concurrent flushes wait for the latest undo and edit using the previous acknowledgement", async () => {
  const first = Promise.withResolvers();
  const writes = [];
  const session = new IdeasSession({
    load: async () => view("r0"),
    save: async (boards, revision) => {
      writes.push([boards[0].name, revision]);
      return writes.length === 1 ? first.promise : { revision: "r2", boards };
    },
  });
  await session.refresh();
  session.edit([board("one")]);
  const saving = session.flush();
  session.undo();
  assert.equal(session.snapshot().dirty, true);
  session.edit([board("two")]);
  session.edit([board("three")]);
  const again = session.flush();
  assert.deepEqual(writes, [["one", "r0"]]);
  first.resolve(view("r1", "one"));
  await Promise.all([saving, again]);
  assert.deepEqual(writes, [["one", "r0"], ["three", "r1"]]);
  assert.equal(session.snapshot().revision, "r2");
  assert.equal(session.snapshot().boards[0].name, "three");
  assert.equal(session.snapshot().dirty, false);
});

test("slow reads cannot replace a newer load, edit or acknowledged save", async () => {
  const slow = Promise.withResolvers();
  let reads = 0;
  const session = new IdeasSession({
    load: () => ++reads === 2 ? Promise.resolve(view("new")) : slow.promise,
    save: async boards => ({ revision: "saved", boards }),
  });
  const initial = session.refresh();
  await session.refresh();
  const check = session.refresh();
  session.edit([board("kept")]);
  await session.flush();
  slow.resolve(view("old", "stale"));
  await Promise.all([initial, check]);
  assert.equal(session.snapshot().revision, "saved");
  assert.equal(session.snapshot().boards[0].name, "kept");
});

test("external edits reset clean history, retain dirty work until explicit reload", async () => {
  const { session, replace, writes } = fixture();
  await session.refresh();
  session.edit([board("saved")]);
  await session.flush();
  replace(view("foreign", "new"));
  await session.refresh();
  assert.equal(session.snapshot().canUndo, false);
  session.edit([board("unsaved")]);
  replace(view("foreign2", "other"));
  await session.refresh();
  assert.equal(session.snapshot().conflict, true);
  assert.equal(session.snapshot().boards[0].name, "unsaved");
  await assert.rejects(session.flush(), /conflict/);
  await session.reload();
  assert.equal(session.snapshot().boards[0].name, "other");
  assert.equal(session.snapshot().dirty, false);
  assert.equal(session.snapshot().conflict, false);
  assert.equal(session.snapshot().canUndo, false);
  assert.deepEqual(writes, ["original"]);
});

test("explicit keep local respects newer changes to the conflicting revision", async () => {
  const { session, replace, writes, disk } = fixture();
  await session.refresh();
  session.edit([board("local")]);
  replace(view("external", "one"));
  await assert.rejects(session.flush(), /revision conflict/);
  assert.equal(session.snapshot().conflict, true);
  assert.equal(session.snapshot().revision, "original");
  replace(view("newer", "two"));
  await session.refresh();
  await assert.rejects(session.overwrite(), /revision conflict/);
  assert.equal(disk().boards[0].name, "two");
  assert.equal(session.snapshot().dirty, true);
  await session.overwrite();
  assert.deepEqual(writes, ["newer"]);
  assert.equal(disk().boards[0].name, "local");
  assert.equal(session.snapshot().conflict, false);
  assert.equal(session.snapshot().canUndo, false);
});

test("transient read and write failures can be retried without losing the unsaved board", async () => {
  let fail = true;
  const session = new IdeasSession({
    load: async () => {
      if (fail) throw new Error("offline");
      return view("r1");
    },
    save: async boards => {
      if (fail) throw new Error("disk full");
      return { revision: "r2", boards };
    },
  });
  await session.refresh();
  assert.match(session.snapshot().error, /offline/);
  fail = false;
  await session.refresh();
  assert.equal(session.snapshot().error, null);
  session.edit([board("new")]);
  fail = true;
  await assert.rejects(session.flush(), /disk full/);
  assert.equal(session.snapshot().dirty, true);
  assert.equal(session.snapshot().boards[0].name, "new");
  fail = false;
  await session.refresh();
  assert.match(session.snapshot().error, /disk full/);
  await session.flush();
  assert.equal(session.snapshot().error, null);
  assert.equal(session.snapshot().dirty, false);
});

test("a watcher cannot cancel an explicit conflict reload, but a newer local edit can", async () => {
  const choice = Promise.withResolvers();
  let reads = 0;
  const session = new IdeasSession({
    load: async () => {
      if (++reads === 1) return view("original");
      if (reads === 2) return view("other", "incoming");
      return choice.promise;
    },
    save: async () => assert.fail("only a conflict decision can enable saves"),
  });
  await session.refresh();
  session.edit([board("local")]);
  await session.refresh();
  assert.equal(session.snapshot().conflict, true);
  const outdated = session.reload();
  session.edit([board("newer")]);
  choice.resolve(view("other", "incoming"));
  await outdated;
  assert.equal(session.snapshot().boards[0].name, "newer");
  assert.equal(session.snapshot().conflict, true);
  await Promise.all([session.reload(), session.refresh()]);
  assert.equal(session.snapshot().boards[0].name, "incoming");
  assert.equal(session.snapshot().conflict, false);
  assert.equal(session.snapshot().dirty, false);
});
