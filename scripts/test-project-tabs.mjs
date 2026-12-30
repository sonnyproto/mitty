// Run from the repo root with node scripts/test-project-tabs.mjs after pnpm build.
// The extra search routes exist solely in a disposable, hidden macOS WebView.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { build } from "vite";
import { checkIdeaTabs } from "./checkIdeaTabs.mjs";

assert.equal(process.platform, "darwin", "These checks target macOS WebKit and ps");
assert.ok(existsSync("dist/index.html"), "Run pnpm build first to allow a normal desktop rebuild");
// The CLI Unix socket under the sandbox HOME must fit macOS's 104-byte sun_path.
const tmp = realpathSync(mkdtempSync("/private/tmp/mt-"));
const outDir = join(tmp, "test-dist");
const subtitleExports = join(tmp, "Subtitle exports");
const profile = randomBytes(6).toString("hex");
const env = { ...process.env };
delete env.MITTY_PROJECT;
delete env.TAURI_CONFIG;
const config = {
  identifier: "com.sonnyproto.mitty.tabtest" + profile,
  build: { frontendDist: outDir },
  app: {
    windows: [{
      label: "main", title: "Mitty tab checks", width: 960, height: 640,
      titleBarStyle: "Overlay", hiddenTitle: true, visible: false, focus: false, incognito: true,
      backgroundThrottling: "disabled",
    }],
    security: { capabilities: ["default", {
      identifier: "tab-test-window", windows: ["main"],
      permissions: ["core:window:allow-close", "core:window:allow-set-size"],
    }] },
  },
};
const runtime = {
  ...env, MITTY_CLI_PROFILE: profile, MITTY_CLI_ALLOW_PTY: "0", MITTY_DISABLE_NATIVE_PLAYBACK: "1",
  HOME: join(tmp, "home"), SHELL: "/bin/sh", PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
};
delete runtime.ENV;
delete runtime.BASH_ENV;
const cargo = ["build", "--locked", "--offline", "--manifest-path", "src-tauri/Cargo.toml",
  "--features", "tauri/custom-protocol", "--bins"];
const bin = name => resolve(env.CARGO_TARGET_DIR || "src-tauri/target", "debug", name);
const a = join(tmp, "North", "Twin"), b = join(tmp, "South", "Twin"), c = join(tmp, "Third");
const missing = join(tmp, "Missing project");
const draft = root => join(root, "episodes", "ep-01", "acts", "act-01", "draft.md");
let app;
let built = false;

async function buildProbe() {
  let injected = false;
  await build({
    logLevel: "warn",
    build: { outDir, emptyOutDir: true },
    plugins: [{
      name: "mitty-test-tab-probe", enforce: "pre",
      transform(source, id) {
        // Replace only the native file dialogs in this disposable build. The
        // actual export picker, project API, Tauri command and file writer run.
        if (id === resolve("src/components/CutView.tsx")) {
          const dialogs = 'import { open, save } from "@tauri-apps/plugin-dialog";';
          assert.ok(source.includes(dialogs), "Update the isolated export dialog override");
          return source.replace(dialogs, `
            const open = async () => ${JSON.stringify(subtitleExports)};
            const save = async () => { throw new Error("Expected a batch export"); };
          `);
        }
        if (id !== resolve("src/App.tsx")) return;
        const point = "useDesktopControl(cmd => {";
        assert.equal(source.split(point).length, 2, "Desktop control entry point changed");
        injected = true;
        return source.replace(point, point + `
          if (cmd.type === "search" && cmd.query === "tabtest:reload") {
            // Reply to the original CLI connection before unloading its listener.
            window.setTimeout(() => {
              localStorage.setItem("mitty:open-projects", JSON.stringify(${JSON.stringify({ roots: [a, missing, b], activeRoot: b })}));
              window.location.reload();
            }, 150);
            return true;
          }
          if (cmd.type === "search" && cmd.query === "tabtest:restored") {
            return {
              saved: JSON.parse(localStorage.getItem("mitty:open-projects") ?? "null"),
              warning: document.querySelector(".restore-warning")?.textContent?.trim(),
            };
          }
          if (cmd.type === "search" && cmd.query.startsWith("tabtest:ideas:"))
            return import("../scripts/ideaProbe").then(m => m.ideaProbe(cmd.query));
          if (cmd.type === "search" && cmd.query.startsWith("tabtest:"))
            return import("../scripts/tabProbe").then(m => m.tabProbe(cmd.query));
        `);
      },
    }],
  });
  assert.ok(injected, "Tab test hook missing");
  built = true;
  const result = spawnSync("cargo", cargo, { env: { ...env, TAURI_CONFIG: JSON.stringify(config) }, stdio: "inherit" });
  assert.equal(result.status, 0, "Isolated desktop build failed");
}

function cli(...args) {
  const res = spawnSync(bin("mitty-cli"), ["--json", ...args], {
    env: runtime, cwd: tmp, encoding: "utf8", timeout: 22000,
  });
  if (res.status !== 0) throw new Error(args.slice(0, 2).join(" ") + " " + (res.error || res.stderr));
  const result = JSON.parse(res.stdout);
  assert.equal(result.ok, true);
  return result.data;
}
const ui = (...args) => cli("ui", ...args);
const probe = (...args) => ui("search", "tabtest:" + JSON.stringify(args));
const view = () => probe("view");

async function waitFor(label, read, accept, timeout = 6000) {
  const until = Date.now() + timeout;
  let result;
  do {
    assert.equal(app.exitCode, null, "Isolated app exited during " + label);
    result = read();
    if (accept(result)) return result;
    await delay(60);
  } while (Date.now() < until);
  throw new Error(label + " timed out: " + JSON.stringify(result)?.slice(0, 800));
}

function check(snapshot, root, count) {
  assert.equal(snapshot.count, count);
  assert.equal(snapshot.roots.length, count);
  assert.equal(snapshot.active, root);
  assert.equal(snapshot.selectedCount, root ? 1 : 0);
  assert.equal(snapshot.visible, root ? 1 : 0);
  assert.ok(snapshot.links && !snapshot.mismatched, "Invalid panel visibility or tab associations");
  return snapshot;
}

async function create(path, count) {
  assert.equal(ui("open", path, "--create").projectRoot, path);
  return check(await waitFor("render Storyboard", view, s => s.storyboard && s.active === path), path, count);
}

function processSample() {
  const ps = spawnSync("/bin/ps", ["-p", String(app.pid), "-o", "rss=", "-o", "time="], { encoding: "utf8" });
  assert.equal(ps.status, 0, ps.stderr);
  const [rss, time] = ps.stdout.trim().split(/\s+/);
  const seconds = time.split(":").reduce((acc, part) => acc * 60 + Number(part), 0);
  assert.ok(Number(rss) > 0 && Number.isFinite(seconds), "Unexpected ps output: " + ps.stdout);
  return { seconds, mib: Number(rss) / 1024, at: performance.now() };
}

async function sample(count) {
  await waitFor("idle prompt", () => ui("state"), s => s.terminalReady && !s.busy);
  await delay(350);
  const first = processSample();
  await delay(2200);
  const last = processSample();
  const cpu = (last.seconds - first.seconds) * 100000 / (last.at - first.at);
  console.log("SAMPLE", count, "open, Mitty debug process only, RSS MiB", last.mib.toFixed(1),
    "idle CPU %", cpu.toFixed(1), "interval ms", Math.round(last.at - first.at));
}

async function checkFocus() {
  check(probe("select", 0), a, 2);
  // Draft remains available to existing CLI workflows even without a sidebar link.
  ui("go", "draft", "-e", "ep-01", "-c", "act-01");
  await waitFor("open the draft editor explicitly", view, s => s.draft === "");
  const otherDraft = () => existsSync(draft(b)) ? readFileSync(draft(b), "utf8") : null;
  const untouched = otherDraft();
  const text = "First line for selection\n" + "Draft line\n".repeat(80);
  const { before, after } = probe("edit", 1, text);
  assert.equal(before.focus, "draft-editor");
  assert.ok(before.selection[3] > 0, "Need a scrollable draft");
  check(after, b, 2);
  await waitFor("draft saved on switch", () => existsSync(draft(a)) && readFileSync(draft(a), "utf8"), saved => saved === text);
  assert.equal(otherDraft(), untouched);
  const restored = check(probe("select", 0), a, 2);
  assert.equal(restored.focus, "draft-editor");
  assert.equal(restored.draft, text);
  assert.deepEqual(restored.selection, before.selection);
  assert.deepEqual(probe("composition", 1), { keyboard: 0, click: 0, focused: true });
  const { ms, after: final } = probe("rapid", 1);
  assert.equal(ms.length, 20);
  check(final, a, 2);
  assert.equal(final.focus, "draft-editor");
  assert.deepEqual(final.selection, before.selection);
  console.log("PASS draft blur/save, focus, caret, scroll and composition guard. 20 DOM switches including layout, ms",
    { total: ms.reduce((x, y) => x + y, 0), max: Math.max(...ms) });
  const next = check(probe("terminal", false), b, 2);
  assert.ok(next.focused && next.consumed);
  const prev = check(probe("terminal", true), a, 2);
  assert.ok(prev.focused && prev.consumed && prev.terminalFocused);
  check(probe("home"), null, 2);
  const alias = join(tmp, "Alias");
  symlinkSync(a, alias, "dir");
  ui("open", alias);
  check(view(), a, 2);
  console.log("PASS xterm Ctrl+Tab and reverse, Projects page and symlink deduplication");
}

async function checkFailedSave() {
  const folder = dirname(draft(a));
  const mode = statSync(folder).mode & 0o777;
  const text = "Retain this unsaved text";
  chmodSync(folder, 0o500);
  try {
    check(probe("edit", 1, text).after, b, 2);
    await waitFor("background write failure", () => cli("-p", a, "ui", "state"), state => !!state.error && !state.busy);
    assert.notEqual(readFileSync(draft(a), "utf8"), text);
    for (const action of ["close", "window"]) {
      check(view(), b, 2);
      probe(action, 0);
      const retained = await waitFor("refused " + action, view, s => s.active === a && /could not be saved/i.test(s.error));
      check(retained, a, 2);
      assert.equal(retained.draft, text);
      if (action === "close") check(probe("select", 1), b, 2);
    }
  } finally {
    chmodSync(folder, mode);
  }
  const retry = text + " and retry";
  check(probe("edit", 1, retry).after, b, 2);
  await waitFor("retry draft save", () => readFileSync(draft(a), "utf8"), saved => saved === retry);
  cli("-p", a, "ui", "dismiss");
  console.log("PASS background save failure prevents both tab and window close and preserves text for retry");
}

async function checkLayout() {
  const roots = [a, b, c];
  for (let i = 3; i < 10; i++) {
    const path = join(tmp, "Another long project title " + i);
    roots.push(path);
    await create(path, roots.length);
  }
  const small = check(view(), roots.at(-1), roots.length);
  assert.deepEqual(small.size, [960, 640]);
  assert.ok(small.overflow && small.tabInView && small.plusInView);
  assert.ok(check(probe("select", 0), a, roots.length).tabInView);
  probe("resize", 1440, 900);
  const wide = await waitFor("large hidden window", view, s => s.size[0] === 1440 && s.size[1] === 900);
  assert.ok(check(wide, a, roots.length).tabInView && wide.plusInView);
  assert.ok(check(probe("select", 9), roots.at(-1), roots.length).tabInView);
  console.log("PASS 10 mounted workspaces at 960×640 and 1440×900, active tab reveal and + reachable");
  check(probe("select", 4), roots[4], roots.length);
  assert.ok(probe("keyClose"), "Synthetic Cmd+W was not consumed");
  roots.splice(4, 1);
  check(await waitFor("Cmd+W", view, s => s.count === roots.length), roots[4], roots.length);
  console.log("PASS simulated Cmd+W closes one tab and selects its right neighbor");
  while (roots.length > 2) cli("-p", roots.pop(), "ui", "close");
  check(view(), b, 2);
}

async function checkBackgroundUndo() {
  ui("open", a);
  ui("go", "draft");
  const input = join(tmp, "silent.mp4");
  assert.equal(spawnSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i",
    "color=c=blue:s=320x180:r=24:d=1", "-an", "-c:v", "libx264", input]).status, 0);
  const other = (...args) => cli("-p", b, ...args);
  const [video] = other("import", input);
  other("index");
  other("ui", "go", "cut");
  const before = ui("state");
  assert.equal(before.projectRoot, a);
  const old = other("cut", "show").cut;
  other("cut", "append", video.id);
  const updated = await waitFor("live background edit", () => other("ui", "state"),
    state => state.transport?.canUndo && state.transport.clips.length > 0);
  assert.equal(updated.projectRoot, b);
  assert.deepEqual(ui("state").nav, before.nav);
  check(view(), a, 2);
  ui("open", b);
  assert.deepEqual(ui("state").transport.clips, updated.transport.clips);
  assert.equal(probe("undo"), true);
  await waitFor("undo connected edit", () => ui("state"), state => state.transport?.canRedo && !state.busy);
  assert.deepEqual(other("cut", "show").cut.clips, old.clips);
  console.log("PASS: background cut edit stays in B and one foreground undo restores it");
}

async function checkStartupRestore() {
  // Begin with all previous test projects closed. Only the incognito
  // WebView's saved list can reopen these folders after navigation.
  const descriptor = join(runtime.HOME, "Library/Caches", "mitty-cli-v1-" + profile, "latest.json");
  const registration = () => statSync(descriptor, { bigint: true }).ino.toString();
  const previous = registration();
  assert.equal(ui("search", "tabtest:reload"), true);
  // control_ready atomically replaces the private descriptor only once the
  // new listener is live. Avoid sending a CLI request into the reload gap.
  await waitFor("WebView re-registration", registration, next => next !== previous, 12000);
  const status = () => ui("search", "tabtest:restored");
  const restored = await waitFor("startup warning and cleaned saved list", status,
    result => result.warning && result.saved?.roots?.length === 2 && result.saved.activeRoot === b);
  assert.deepEqual(restored.saved, { roots: [a, b], activeRoot: b });
  assert.deepEqual(check(view(), b, 2).roots, [a, b]);
  const state = ui("state");
  assert.equal(state.desktopPid, app.pid);
  assert.equal(state.projectRoot, b);
  assert.deepEqual(state.projects.map(p => [p.root, p.active]), [[a, false], [b, true]]);
  assert.equal(existsSync(missing), false);
  ui("close");
  check(view(), a, 1);
  const changed = await waitFor("updated list after close", status,
    result => result.saved?.roots?.length === 1 && result.saved.activeRoot === a);
  assert.deepEqual(changed.saved, { roots: [a], activeRoot: a });
  ui("close");
  check(view(), null, 0);
  console.log("PASS restored tab order and foreground after reload, warned and removed missing project, persisted close");
}

async function checkClipArchive() {
  const root = join(tmp, "Archive drag");
  const name = "Outtakes";
  const tree = () => probe("clipTree");
  const list = () => cli("-p", root, "clip", "list").clips;
  const archived = () => list().filter(clip => clip.archived).map(clip => clip.name);
  await create(root, 1);
  cli("-p", root, "clip", "create", name);
  const before = await waitFor("expanded clip and archive target", tree,
    s => s?.storyboard && s.main.includes(name) && s.expanded != null);
  assert.equal(before.draft, false, "Single-episode tree still offers Draft");
  assert.equal(before.description, false, "Single-episode tree still offers Description");
  assert.deepEqual(archived(), []);
  const order = list().map(clip => clip.name);
  probe("dragClip", name, true);

  async function revealArchived() {
    const collapsed = await waitFor("clip leaves main list", tree, s =>
      s?.main.length === 1 && !s.main.includes(name) && s.expanded != null);
    assert.deepEqual(collapsed.main, before.main.filter(label => label !== name));
    if (collapsed.expanded === "true") {
      probe("toggleArchive");
      await waitFor("collapse Archive", tree, s => s?.expanded === "false" && !s.archived.length);
    }
    probe("toggleArchive");
    const open = await waitFor("expand Archive", tree, s => s?.expanded === "true" && s.archived.includes(name));
    assert.deepEqual(open.archived, [name]);
    assert.deepEqual(archived(), [name]);
  }

  await revealArchived();
  ui("close");
  check(view(), null, 0);
  ui("open", root);
  await revealArchived();
  probe("dragClip", name, false);
  const restored = await waitFor("drag back to main list", tree, s => s?.main.includes(name) && !s.archived.length);
  assert.deepEqual(restored.main, before.main);
  assert.deepEqual(archived(), []);
  assert.deepEqual(list().map(clip => clip.name), order, "Archive changed the episode order");
  const run = (...args) => cli("-p", root, ...args);
  const pool = () => probe("pool");
  const [shared] = run("import", "-e", "ep-01", join(tmp, "silent.mp4"));
  run("index");
  ui("go", "pool", "-e", "ep-01", "unassigned");
  const pending = await waitFor("one unassigned video", pool, s => s.unassigned && s.ids[0] === shared.id);
  assert.equal(pending.append, undefined);
  probe("poolDestination", name);
  await waitFor("destination clip", pool, s => s.move?.includes(name));
  probe("poolButton", "Move file to ");
  await waitFor("empty Unassigned disappears", pool, s => !s.unassigned && !s.ids.length && !s.error);
  ui("go", "pool", "-c", name);
  const moved = await waitFor("moved video", pool, s => s.ids.length === 1 && s.append === "Append to " + name);
  assert.notEqual(moved.ids[0], shared.id);
  assert.deepEqual(run("pool", "list", "-c", name).map(row => row.assetId), moved.ids);
  probe("poolButton", "Append to ");
  const cut = clip => run("cut", "show", "-c", clip).cut.clips;
  const linked = await waitFor("append only to the selected clip", () => cut(name), clips => clips.length > 0);
  assert.deepEqual(linked.map(item => item.track).sort(), ["a1", "v1"]);
  assert.ok(linked[0].linkId && linked.every(item => item.linkId === linked[0].linkId && item.assetId === moved.ids[0]));
  assert.deepEqual(cut("act-01"), []);
  console.log("PASS move an unassigned file, hide the empty list, and append to its clip from the pool");

  cli("-p", root, "episode", "create", "ep-02");
  ui("go", "storyboard", "-e", "ep-01", "-c", "act-01");
  const multi = await waitFor("expanded episode and clip", tree, s => s?.episode && s.storyboard && s.main.includes(name));
  assert.equal(multi.draft, false, "Multi-episode tree still offers Draft");
  assert.equal(multi.description, false, "Episode or clip still offers Description");
  ui("close");
  check(view(), null, 0);
  console.log("PASS sidebar archive by mouse, expand, reopen, drag back, and no Draft or Description links");
}

async function checkClipNesting() {
  const root = join(tmp, "Clip nesting");
  const first = "act-01", second = "Second", third = "Third";
  const pages = ["Storyboard", "Generation Pool", "Timeline"];
  const outline = () => probe("outline");
  const list = () => cli("-p", root, "clip", "list").clips;
  const drop = (source, target, position) => probe("dropClip", source, { target, position });
  const names = (rows, parent) => rows.filter(row => row.parent === parent).map(row => row.name);
  await create(root, 1);
  const [initial] = outline();
  assert.equal(initial.name, first);
  assert.deepEqual(initial.pages, pages);
  assert.deepEqual(initial.current, ["Storyboard"]);
  for (const name of [second, third]) cli("-p", root, "clip", "create", name);
  await waitFor("three empty clips", outline, rows => isDeepStrictEqual(names(rows, null), [first, second, third]));

  // Put real source and document data on a child before moving it twice.
  const child = (...args) => cli("-p", root, ...args, "-c", third);
  child("draft", "set", "--text", "Keep this script");
  const board = child("storyboard", "set", "--text", JSON.stringify([{ id: "first", durationMs: 1700 }]),
    "--expect", child("storyboard", "get").revision);
  const [take] = child("import", join(tmp, "silent.mp4"));
  cli("-p", root, "index");
  drop(first, second, "inside");
  const grouped = await waitFor("expanded parent on Timeline", outline,
    rows => rows.some(row => !row.parent && row.current.includes("Timeline") && names(rows, row.name).length === 2));
  const parent = grouped.find(row => row.current.includes("Timeline"));
  assert.deepEqual(parent.pages, ["Timeline"]);
  const group = parent.name;
  await waitFor("edit new parent timeline", () => ui("state"), s => s.transport?.act === group && !s.busy);

  // Compare the rendered hierarchy with the saved outline, including sibling order.
  async function verify(top, children) {
    await waitFor("sidebar order " + JSON.stringify({ top, children }), outline, rows =>
      rows.length === top.length + children.length &&
      isDeepStrictEqual(names(rows, null), top) && isDeepStrictEqual(names(rows, group), children));
    const clips = list();
    assert.deepEqual(clips.filter(clip => clip.topLevel).map(clip => clip.name), top);
    const saved = clips.find(clip => clip.name === group);
    assert.deepEqual(saved.children, children);
    assert.equal(saved.durationSec, children.length * 3, "Each empty child should occupy three seconds");
  }

  await verify([group, third], [first, second]);
  await waitFor("linked V1 blocks", () => probe("timelineChildren"), order => isDeepStrictEqual(order, [first, second]));
  probe("sortChild", first, second);
  await verify([group, third], [second, first]);
  await waitFor("undo after child reorder", () => ui("state"), s => s.transport?.canUndo && !s.busy);
  assert.equal(probe("undo"), true);
  await verify([group, third], [first, second]);
  console.log("PASS parent timeline drag updates the clip tree and undo restores both");
  probe("expandClip", second);
  const nested = await waitFor("expanded nested leaf", outline, rows => rows.some(row => row.name === second && row.pages.length));
  assert.deepEqual(nested.find(row => row.name === second).pages, pages);
  assert.deepEqual(nested.find(row => row.name === group).pages, ["Timeline"]);

  drop(first, second, "after");
  await verify([group, third], [second, first]);
  drop(first, second, "before");
  await verify([group, third], [first, second]);
  drop(third, group, "inside");
  await verify([group], [first, second, third]);
  drop(first, group, "before");
  await verify([first, group], [second, third]);
  drop(third, group, "after");
  await verify([first, group, third], [second]);

  drop(third, group, "inside");
  await verify([first, group], [second, third]);
  probe("liftClip", third);
  await verify([first, group, third], [second]);
  assert.equal(child("draft", "get").content, "Keep this script");
  assert.deepEqual(child("storyboard", "get").shots, board.shots);
  assert.deepEqual(child("pool", "list").map(item => item.assetId), [take.id]);
  assert.deepEqual(readFileSync(join(root, take.relPath)), readFileSync(join(tmp, "silent.mp4")));
  console.log("PASS moving out preserves the child storyboard, pool file, media ID and legacy draft");
  probe("clipMenu", group);
  await waitFor("enable parent pages", () => probe("chooseClipAction", "Show Storyboard and Generation Pool"), Boolean);
  await waitFor("parent exposes all pages", outline, rows =>
    rows.some(row => row.name === group && isDeepStrictEqual(row.pages, pages)));
  await verify([first, group, third], [second]);
  ui("close");
  check(view(), null, 0);
  console.log("PASS Storyboard default, sidebar grouping, nested reorder, drop into and out of a parent, and parent pages");
}

async function checkProjectSubtitles() {
  const root = join(tmp, "Multilingual");
  await create(root, 1);
  const edit = (...args) => cli("-p", root, ...args);
  const captions = () => probe("captions");
  const click = name => waitFor("click " + name, () => probe("captionClick", name), Boolean);
  const field = (name, value) => waitFor("set " + name, () => probe("captionField", name, value), Boolean);
  const zh = "下站见", en = "See you there";
  const cue = (id, text) => ({ id, text, startSec: 0, endSec: 0.9 });
  const first = "act-01", other = "Next";
  edit("clip", "create", other);
  const [source] = edit("import", join(tmp, "silent.mp4"), "-e", "ep-01");
  edit("index");
  for (const clip of [first, other]) {
    edit("cut", "append", source.id, "-c", clip);
    edit("cut", "subtitles", JSON.stringify({ language: "zh", cues: [cue("zh1", zh)] }), "-c", clip);
    edit("cut", "subtitle-language", "en", JSON.stringify({ cues: [cue("en1", en)] }), "-c", clip);
  }
  async function openClip(clip) {
    ui("go", "cut", "-c", clip);
    await waitFor("caption timeline " + clip, () => ui("state"), s => s.transport?.act === clip && !s.busy);
    ui("seek", "0.4");
  }
  await openClip(first);
  const time = ui("state").transport.playhead;
  async function verify(lines, lane) {
    await waitFor("monitor and S1 " + JSON.stringify({ lines, lane }), captions,
      s => isDeepStrictEqual(s.lines, lines) && isDeepStrictEqual(s.lane, [lane]));
    assert.equal(ui("state").transport.playhead, time, "Changing subtitles must preserve the playhead");
  }
  async function choose(name) {
    await click("Subtitles");
    await click(name);
  }
  await verify([zh], "zh1");
  await choose("Off");
  await verify([], "zh1");
  await choose("English");
  await verify([en], "zh1");
  await choose("Manage subtitles…");
  await field("Edit on the timeline", "en");
  await click("Presets");
  await click("New preset");
  await field("Preset name", "Bilingual");
  await field("Top language", "en");
  await field("Bottom language", "zh");
  await click("Swap languages");
  await click("Create preset");
  const file = join(root, "subtitle-presets.json");
  const saved = await waitFor("saved subtitle preset", () => existsSync(file) && JSON.parse(readFileSync(file, "utf8")),
    entries => entries?.[0]?.name === "Bilingual");
  assert.deepEqual(saved[0].languages, ["zh", "en"]);
  await click("Close subtitles");
  await choose("Chinese");
  await verify([zh], "en1");
  await choose("Bilingual");
  await verify([zh, en], "en1");
  await openClip(other);
  await choose("Bilingual");
  await verify([zh, en], "zh1");
  console.log("PASS project subtitle preset, line order, independent S1 selection, playback position and clip switch");

  mkdirSync(subtitleExports);
  const files = () => readdirSync(subtitleExports).filter(name => name.endsWith(".srt"));
  async function exportPair(total) {
    await click("Export");
    const picker = await waitFor("default to active preview", captions, s => s.outputs.length > 0);
    assert.deepEqual(picker.outputs, ["Burn into MP4 · Bilingual"]);
    await click("Burn into MP4 · Bilingual");
    await click("Export SRT · English");
    await click("Export SRT · Bilingual");
    await click("Export 2 files…");
    await waitFor("batch Tauri SRT export", captions, s => files().length === total && s.toast?.includes("Exported 2 files"));
  }
  await exportPair(2);
  const contents = () => files().map(name => readFileSync(join(subtitleExports, name), "utf8").replaceAll("\r", ""));
  assert.ok(contents().some(text => text.includes(en) && !text.includes(zh)));
  assert.ok(contents().some(text => text.includes(zh + "\n" + en)));
  const originals = files().map(name => [name, statSync(join(subtitleExports, name)).ino]);
  await exportPair(4);
  for (const [name, inode] of originals) assert.equal(statSync(join(subtitleExports, name)).ino, inode);
  ui("close");
  check(view(), null, 0);
  console.log("PASS preview defaults, single and combined SRT files, repeated batch keeps existing outputs");
}

async function run() {
  await buildProbe();
  mkdirSync(runtime.HOME);
  app = spawn(bin("mitty"), [], { env: runtime, cwd: tmp, stdio: "inherit" });
  const ready = await waitFor("isolated CLI", () => {
    try { return ui("state"); }
    catch (error) { if (!String(error).includes("no compatible running")) throw error; }
  }, Boolean, 12000);
  assert.equal(ready.desktopPid, app.pid, "CLI attached to the wrong process");
  assert.equal(ready.projectRoot, null);
  check(view(), null, 0);
  await create(a, 1);
  await sample(1);
  const twins = await create(b, 2);
  assert.deepEqual(twins.labels, ["Twin · North", "Twin · South"]);
  await sample(2);
  await create(c, 3);
  await sample(3);
  probe("menu");
  check(await waitFor("close-tab event", view, s => s.count === 2), b, 2);
  console.log("PASS macOS close-tab event closes a single project");
  await checkFocus();
  await checkFailedSave();
  await create(c, 3);
  await checkLayout();
  await checkBackgroundUndo();
  await checkIdeaTabs({ a, b, tmp, cli });
  ui("close");
  ui("close");
  check(view(), null, 0);
  await checkStartupRestore();
  await checkClipArchive();
  await checkClipNesting();
  await checkProjectSubtitles();
  ui("open", c);
  assert.deepEqual(probe("sidebar"), { projectRows: 0, switcher: false, search: true });
  cli("-p", c, "episode", "create", "ep-02");
  const sidebar = await waitFor("episode switcher", () => probe("sidebar"), s => s.switcher);
  assert.deepEqual(sidebar, { projectRows: 1, switcher: true, search: true });
  ui("close");
  console.log("PASS sidebar skips duplicate project name and shows the switcher for multiple episodes");
  ui("quit");
  for (let i = 0; i < 100 && app.exitCode === null; i++) await delay(50);
  assert.equal(app.exitCode, 0, "Isolated desktop did not quit normally");
}

try {
  await run();
} finally {
  if (app && app.exitCode === null && app.signalCode === null) {
    const stopped = new Promise(resolve => app.once("exit", resolve));
    app.kill();
    await stopped;
  }
  rmSync(tmp, { recursive: true, force: true });
  if (built) {
    const restore = spawnSync("cargo", cargo, { env, stdio: "inherit" });
    assert.equal(restore.status, 0, "Failed to restore normal desktop build");
  }
}
