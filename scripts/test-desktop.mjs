// Exercise the real Tauri editor on a throwaway project, through its public CLI.
// An isolated webview and pipe registry keep the developer's project untouched.
import { spawn, spawnSync } from "node:child_process";
import { strict as assert } from "node:assert";
import { mkdirSync, unlinkSync, mkdtempSync, realpathSync, rmSync, existsSync, readFileSync, writeFileSync, readdirSync, rmdirSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

const env = {
  ...process.env,
  MITTY_CLI_ALLOW_PTY: "0",
  MITTY_DISABLE_NATIVE_PLAYBACK: "0",
  MITTY_CLI_PROFILE: randomBytes(5).toString("hex"),
  TAURI_CONFIG: JSON.stringify({"identifier":"com.sonnyproto.mitty.tests","app":{"windows":[{"label":"main","title":"Mitty CLI checks","width":1200,"height":850,"visible":false,"focus":false,"incognito":true,"backgroundThrottling":"disabled"}]}}),
};
delete env.MITTY_PROJECT;
const bin = name => resolve(process.env.CARGO_TARGET_DIR || "src-tauri/target", "debug", name + (process.platform === "win32" ? ".exe" : ""));
const buildArgs = ["build", "--locked", "--offline", "--manifest-path", "src-tauri/Cargo.toml", "--features", "tauri/custom-protocol", "--bins"];
const build = spawnSync("cargo", buildArgs, { env, stdio: "inherit" });
assert.equal(build.status, 0, "test build failed");
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "mitty-bridge-")));
const project = join(tmp, "片场 Test");
const original = join(tmp, "take.mp4");
const audio = join(tmp, "voice.wav");
// Exercise the environment of a Finder-launched app when Homebrew is available.
const hasHomebrewMedia = process.platform === "darwin" && ["/opt/homebrew/bin", "/usr/local/bin"]
  .some(dir => ["ffmpeg", "ffprobe"].every(tool => existsSync(join(dir, tool))));
const desktopEnv = { ...env };
if (hasHomebrewMedia) {
  // Temporarily insert a gate in front of a single FFmpeg export. Keep the
  // directory empty for the Finder PATH fallback and all other media tests.
  desktopEnv.PATH = tmp + ":/usr/bin:/bin:/usr/sbin:/sbin";
  desktopEnv.MITTY_TEST_GATE = tmp;
}
// Keep the existing WebView decoder checks on every platform. The second,
// CLI-launched process below exercises automatic macOS backend selection.
const app = spawn(bin("mitty"), [], {
  env: { ...desktopEnv, MITTY_DISABLE_NATIVE_PLAYBACK: "1" }, stdio: "inherit",
});

function cli(...args) {
  const res = spawnSync(bin("mitty-cli"), ["--json", ...args], {
    env, encoding: "utf8", timeout: 25000,
  });
  if (res.status !== 0) throw new Error(JSON.stringify(args) + " " + (res.error || res.stderr));
  const result = JSON.parse(res.stdout);
  assert.equal(result.ok, true);
  return result.data;
}
const windowAction = (...args) => cli("ui", ...args);
const edit = (...args) => cli("-p", project, ...args);
const state = () => windowAction("state");

async function checkPool(ids) {
  // Two different clip pools can have the same number of visible cards.
  const expected = [...ids].sort();
  let current;
  for (let i = 0; i < 65; i++) {
    current = state();
    const actual = current.assets.sort();
    if (current.nav.kind === "pool" && actual.length === expected.length &&
        actual.every((id, index) => id === expected[index])) return;
    await delay(50);
  }
  assert.equal(current.nav.kind, "pool");
  assert.deepEqual(current.assets, expected);
}

async function checkClipPools(image) {
  const root = join(tmp, "Clip pools");
  const run = (...args) => cli("-p", root, ...args);
  const first = "act-01", second = "Outtakes", episode = "ep-01";
  const list = clip => run("pool", "list", ...(clip ? ["-c", clip] : ["-e", episode]));
  const ids = clip => list(clip).map(row => row.assetId).sort();
  windowAction("open", root, "--create");
  run("clip", "create", second);
  const [one] = run("import", "-c", first, image);
  const [two] = run("import", "-c", second, image);
  const [shared] = run("import", "-e", episode, original);
  assert.deepEqual(run("index").errors, []);
  assert.notEqual(one.id, two.id);
  assert.deepEqual(ids(), [one.id, two.id, shared.id].sort());
  assert.deepEqual(ids(first), [one.id]);
  assert.deepEqual(ids(second), [two.id]);
  const owners = asset => list().find(row => row.assetId === asset.id).clipIds;
  assert.deepEqual(owners(one), [first]);
  assert.deepEqual(owners(two), [second]);
  assert.deepEqual(owners(shared), []);
  run("pool", "edit", two.id, "-c", second, "--title", "Second only");
  assert.throws(() => run("pool", "edit", two.id, "-c", first, "--title", "Wrong clip"), /not in this Generation Pool/i);
  assert.equal(list(second)[0].title, "Second only");
  run("ui", "go", "pool", "-c", second);
  await checkPool([two.id]);
  run("ui", "go", "pool", "-e", episode, "unassigned");
  await checkPool([shared.id]);
  run("ui", "go", "pool", "-c", first);
  await checkPool([one.id]);

  // The open canvas must follow edits without navigating away or refreshing.
  const [placed] = run("cut", "append", shared.id, "-c", first).cut.clips;
  await checkPool([one.id, shared.id]);
  assert.deepEqual(owners(shared), [first]);
  assert.deepEqual(ids(first), [one.id, shared.id].sort());
  assert.deepEqual(ids(second), [two.id]);
  const [alsoPlaced] = run("cut", "append", shared.id, "-c", second).cut.clips;
  assert.deepEqual(owners(shared).sort(), [first, second].sort());
  run("cut", "delete", placed.id, "-c", first);
  await checkPool([one.id]);
  assert.deepEqual(owners(shared), [second]);
  assert.deepEqual(ids(first), [one.id]);
  run("ui", "go", "pool", "-c", second);
  await checkPool([two.id, shared.id]);
  run("cut", "delete", alsoPlaced.id, "-c", second);
  await checkPool([two.id]);
  assert.deepEqual(owners(shared), []);
  assert.deepEqual(ids(second), [two.id]);
  run("ui", "go", "pool", "-e", episode, "unassigned");
  await checkPool([shared.id]);
  run("ui", "close");
  windowAction("forget", root);
  console.log("PASS: separate clip pools, scoped edits and live assignment of shared media by cut references");
}

async function ready() {
  for (let i = 0; i < 80; i++) {
    assert.equal(app.exitCode, null, "desktop process exited");
    try { return state(); } catch (error) {
      if (!error.message.includes("no compatible running") && !error.message.includes("timed out")) throw error;
      if (i === 79 || error.message.includes("timed out")) throw error;
    }
    await delay(100);
  }
}
let failed = false;
try {
  assert.equal((await ready()).projectRoot, null);
  assert.equal(windowAction("launch").projectRoot, null);
  assert.equal(state().terminalInput, false);
  assert.throws(() => windowAction("terminal", "--input", "sample"), /terminal input is off/);
  console.log("Window acknowledged CLI. Testing media workflow.");
  windowAction("open", project, "--create");
  assert.equal(state().projectRoot, project);
  assert.deepEqual(state().projects, [{ root: project, active: true, busy: false }]);
  const defaultTree = [{ id: "ep-01", expanded: true, acts: [{ name: "act-01", expanded: true }] }];
  assert.deepEqual(state().tree, defaultTree);
  assert.equal(state().actTab, "storyboard");
  const initialPage = state().nav;
  windowAction("collapse", "-e", "ep-01", "-a", "act-01");
  assert.equal(state().tree[0].acts[0].expanded, false);
  windowAction("collapse", "-e", "ep-01");
  assert.equal(state().tree[0].expanded, false);
  assert.deepEqual(state().nav, initialPage);
  windowAction("expand", "-e", "ep-01", "-a", "act-01");
  assert.deepEqual(state().tree, defaultTree);
  assert.throws(() => windowAction("expand", "-e", "missing"), /unknown episode/);
  assert.throws(() => windowAction("collapse", "-a", "unknown"), /unknown clip/);
  assert.throws(() => windowAction("quit"), /close the project/);
  assert.equal(state().desktopPid, app.pid);
  assert.equal(cli("--active","status").stats.watching, true);
  assert.equal(windowAction("recent")[0].path, project);
  assert.equal(existsSync(join(project, "project.md")), false);
  assert.deepEqual(edit("memory", "list").entries, []);
  const awaitDescription = async (doc, episodeId = "ep-01", act) => {
    for (let i = 0; i < 55 && state().memory?.document?.revision !== doc.revision; i++) await delay(80);
    const current = state();
    assert.deepEqual(current.nav, { kind: "description", episodeId, ...(act ? { act } : {}) });
    assert.equal(current.memory.document.source, doc.source);
    assert.equal(current.memory.document.revision, doc.revision);
    assert.equal(current.memory.document.dirty, false);
    assert.equal(current.memory.document.conflict, false);
  };
  windowAction("go", "description", "-e", "ep-01");
  const emptyEpisode = edit("description", "get");
  await awaitDescription(emptyEpisode);
  assert.equal(existsSync(join(project, emptyEpisode.source)), false);
  await awaitDescription(edit("description", "set", "--text", "Episode overview", "--expect", emptyEpisode.revision));
  windowAction("go", "description", "-a", "act-01");
  const emptyAct = edit("description", "get", "-a", "act-01");
  await awaitDescription(emptyAct, "ep-01", "act-01");
  writeFileSync(join(project, emptyAct.source), "External act description");
  const changedAct = edit("description", "get", "-a", "act-01");
  await awaitDescription(changedAct, "ep-01", "act-01");
  assert.throws(() => edit("description", "set", "-a", "act-01", "--text", "Stale",
    "--expect", emptyAct.revision), /revision conflict/);
  assert.equal(edit("description", "list").items[0].summary, "Episode overview");
  assert.equal(edit("description", "list", "-e", "ep-01").items[0].summary, changedAct.content);
  assert.deepEqual(edit("memory", "list").entries, []);
  assert.throws(() => windowAction("go", "description", "-a", "missing"), /unknown clip/);
  edit("memory", "mkdir", "记录/世界观");
  const docName = "记录/世界观/城市.md";
  const blank = edit("memory", "create", docName);
  assert.deepEqual(blank.unlinked, []);
  const awaitNote = async doc => {
    for (let i = 0; i < 55 && state().memory?.document?.revision !== doc.revision; i++) await delay(80);
    const current = state();
    assert.deepEqual(current.nav, { kind: "memory", path: doc.path });
    assert.equal(current.memory.document.revision, doc.revision);
    assert.equal(current.memory.document.conflict, false);
    assert.equal(current.memory.document.dirty, false);
  };
  windowAction("go", "memory", docName);
  await awaitNote(blank);
  assert.deepEqual(state().memory.expanded.sort(), [".","记录","记录/世界观"]);
  windowAction("collapse", "--memory", "记录");
  assert.equal(state().memory.expanded.includes("记录"), false);
  windowAction("expand", "--memory", "记录");
  assert.equal(state().nav.path, docName);
  const first = edit("memory", "set", docName, "--text", "# Shared\n\n多集通用", "--expect", blank.revision);
  await awaitNote(first);
  edit("memory","rename","记录","资料");
  const note = "资料/世界观/城市.md";
  const file = join(project, "memory", note);
  await awaitNote(edit("memory","get",note));
  assert.equal(readFileSync(file, "utf8"), first.content);
  writeFileSync(file, "# Shared\n\nExternal edit");
  const external = edit("memory", "get", note);
  await awaitNote(external);
  assert.throws(() => edit("memory", "set", note, "--text", "stale", "--expect", first.revision), /revision conflict/);
  assert.throws(() => windowAction("go", "memory", "../secret.md"), /unknown memory note/);
  windowAction("go", "draft");
  assert.equal(state().actTab, "draft");
  assert.equal(edit("draft", "get").content, "");
  edit("draft", "set", "--text", "车站 / Test");
  assert.equal(edit("draft", "get").content, "车站 / Test");
  windowAction("go", "storyboard", "-e", "ep-01", "-a", "act-01");
  const awaitStoryboard = async doc => {
    for (let i = 0; i < 55 && state().storyboard?.revision !== doc.revision; i++) await delay(80);
    const current = state();
    assert.equal(current.actTab, "storyboard");
    assert.deepEqual(current.nav, initialPage);
    assert.equal(current.transport, null);
    assert.deepEqual(current.storyboard, {
      revision: doc.revision, shotCount: doc.shots.length, dirty: false, conflict: false, error: null,
    });
  };
  const planPath = join(project, "episodes", "ep-01", "acts", "act-01", "storyboard.json");
  const emptyPlan = edit("storyboard", "get", "-a", "act-01");
  await awaitStoryboard(emptyPlan);
  assert.equal(existsSync(planPath), false);
  const shots = [{ id: "first", title: "Shot 1", durationMs: 1250 }];
  await awaitStoryboard(edit("storyboard", "set", "-a", "act-01", "--text", JSON.stringify(shots),
    "--expect", emptyPlan.revision));
  writeFileSync(planPath, JSON.stringify({ version: 1, shots: [...shots, { id: "second", durationMs: 2400 }] }));
  await awaitStoryboard(edit("storyboard", "get", "-a", "act-01"));
  assert.throws(() => edit("storyboard", "set", "-a", "act-01", "--text", "[]", "--expect", emptyPlan.revision),
    /revision conflict/);
  windowAction("go", "draft");
  assert.equal(state().storyboard, null);
  assert.equal(edit("draft", "get").content, "车站 / Test");
  edit("character", "create", "甲");
  const generalNotes = edit("memory", "list").entries;
  assert.ok(generalNotes.every(entry => !entry.path.startsWith("profile:")));
  const expandedNotes = state().memory.expanded;
  const awaitProfile = async (kind, name) => {
    const path = `profile:${kind}s/${name}.md`;
    const note = edit("memory", "get", path);
    for (let i = 0; i < 55 && state().memory?.document?.revision !== note.revision; i++) await delay(80);
    const current = state();
    assert.deepEqual(current.nav, {kind, name});
    assert.equal(current[kind + "Tab"], "profile");
    assert.equal(current.memory.document.source, note.source);
    assert.equal(current.memory.document.revision, note.revision);
    assert.equal(current.memory.document.dirty, false);
    assert.deepEqual(current.assets, []);
    return note;
  };
  windowAction("go", "character", "甲", "--tab", "profile");
  const profile = await awaitProfile("character", "甲");
  assert.match(profile.content, /## Appearance\n\n## Personality/);
  writeFileSync(join(project, profile.source), "## 身份\n\nNew role");
  await awaitProfile("character", "甲");
  windowAction("go", "memory", profile.path);
  await awaitProfile("character", "甲");
  edit("environment", "create", "月台");
  windowAction("go", "environment", "月台", "--tab", "profile");
  await awaitProfile("location", "月台");
  assert.equal(state().nav.name,"月台");
  edit("environment", "rename", "月台", "站台");
  await awaitProfile("location", "站台");
  assert.equal(state().nav.name,"站台");
  assert.equal(state().nav.kind,"location");
  edit("prop","create","站台");
  windowAction("go", "memory", "profile:props/站台.md");
  await awaitProfile("prop", "站台");
  for (const [kind, name] of [["character", "甲"], ["location", "站台"], ["prop", "站台"]]) {
    windowAction("go", kind, name, "--tab", "profile");
    await awaitProfile(kind, name);
    windowAction("go", kind, name);
    const page = state();
    assert.equal(page[kind + "Tab"], "all");
    assert.equal(page.memory.document.path, `profile:${kind}s/${name}.md`);
    windowAction("go", kind, name, "--tab", "visuals");
    assert.equal(state()[kind + "Tab"], "visuals");
    assert.equal(state().memory.document, null);
  }
  windowAction("go", "memory", "profile:props/站台.md");
  await awaitProfile("prop", "站台");
  assert.deepEqual(state().memory.expanded, expandedNotes);
  assert.deepEqual(edit("memory", "list").entries, generalNotes);
  assert.throws(() => windowAction("expand", "--memory", "profile:characters"), /unknown memory folder/);
  assert.throws(() => windowAction("go", "memory", "profile:props/missing.md"), /unknown library profile/);
  assert.deepEqual(windowAction("search","站台","--library"),{characters:[],locations:["站台"],props:["站台"]});
  assert.equal(state().library.count,2);
  windowAction("collapse","--library","location");
  assert.deepEqual(state().library.collapsed,["location"]);
  windowAction("expand","--library","location");
  assert.deepEqual(state().library.collapsed,[]);
  const onlyProps=windowAction("search","站","--library","--kind","prop");
  assert.deepEqual(onlyProps,edit("library","站","--kind","prop"));
  assert.deepEqual(state().library,{query:"站",kind:"prop",collapsed:[],count:1});
  windowAction("go","prop","站台");
  assert.equal(state().nav.kind,"prop");
  edit("prop","rename","站台","车票");
  assert.deepEqual(state().nav,{kind:"prop",name:"车票"});
  assert.equal(state().library.query,"");
  assert.equal(state().library.kind,null);
  windowAction("go","location","站台");
  assert.equal(state().nav.name,"站台");
  windowAction("search","甲","--library");
  assert.equal(state().library.count,1);
  windowAction("search","","--library");
  edit("act", "create", "final");
  windowAction("go","generations");
  windowAction("target", "final");
  assert.equal(state().target, "final");
  // Hidden webviews can still play through the system speakers. Keep real
  // AAC and WAV tracks for clock tests, but generate only silent samples.
  const silence = "anullsrc=r=48000:cl=mono:d=";
  assert.equal(spawnSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=24:duration=3",
    "-f", "lavfi", "-i", silence + "3", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", original], {stdio:"inherit"}).status, 0);
  assert.equal(spawnSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", silence + "2", audio], {stdio:"inherit"}).status, 0);
  const shot=edit("import", original)[0];
  const voice=edit("import", "--character","甲",audio)[0];
  assert.deepEqual(edit("index").errors,[]);
  for(let i=0;i<100 && edit("status").stats.ready!==2;i++) await delay(100);
  assert.equal(edit("status").stats.ready,2);
  const legacyDir = join(project, ".mitty/cache/proxies");
  assert.deepEqual(existsSync(legacyDir) ? readdirSync(legacyDir) : [], [], "index created a video proxy");
  // Simulate a project with a playable preview left over from an older build.
  // A broken file would let a proxy-first player fall back and pass the test.
  const indexed = edit("asset", "show", shot.id);
  const legacyName = `${shot.id}_${indexed.mtimeMs}.mp4`;
  mkdirSync(legacyDir, { recursive: true });
  assert.equal(spawnSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i",
    "color=c=black:s=960x540:r=24:d=3", "-c:v", "libx264", join(legacyDir, legacyName)], {stdio:"inherit"}).status, 0);
  assert.deepEqual(edit("index").errors, []);
  assert.equal(edit("asset", "show", shot.id).proxyFile, undefined);
  const locationClip=edit("import","--location","站台",original)[0];
  const propClip=edit("import","--prop","车票",original)[0];
  windowAction("go","location","站台");
  assert.deepEqual(state().assets,[locationClip.id]);
  windowAction("go","prop","车票");
  assert.deepEqual(state().assets,[propClip.id]);
  windowAction("go","generations");
  assert.deepEqual(state().assets,[shot.id]);
  edit("asset","note", shot.id, "车站镜头");
  windowAction("search", "车站镜头");
  assert.deepEqual(state().assets,[shot.id]);
  windowAction("search","票","--library");
  assert.equal(state().search,"车站镜头");
  assert.equal(state().library.count,1);
  windowAction("search","","--library");
  windowAction("search", "take");
  assert.deepEqual(state().assets,[shot.id]);
  windowAction("select",shot.id);
  assert.equal(state().selectedId,shot.id);
  windowAction("camera","--x","15","--y","25","--zoom","1.4");
  assert.equal(state().camera.zoom,1.4);
  windowAction("camera");
  assert.equal(state().camera.zoom,1);
  windowAction("preview",shot.id);
  assert.equal(state().preview,shot.id);
  const checkVideo = async id => {
    for (let i=0;i<40 && !(state().video?.time > 0.25);i++) await delay(80);
    const video = state().video;
    assert.equal(video?.asset, id);
    assert.equal(video.error, null);
    assert.equal(video.muted, false);
    assert.deepEqual([video.videoWidth, video.videoHeight], [1280, 720], "player must decode the original");
    assert.ok(video.time > 0.25 && !video.paused, JSON.stringify(video));
  };
  await checkVideo(shot.id);
  windowAction("stop");
  assert.equal(state().video, null);
  windowAction("go","character","甲","--tab","voices");
  assert.deepEqual(state().assets,[voice.id]);
  windowAction("preview",voice.id);
  assert.equal(state().preview,voice.id);
  // A successful play() alone doesn't verify the media clock runs. Allow the
  // two-second voice to finish and reset the card through the real ended event.
  await delay(350);
  assert.equal(state().preview, voice.id);
  for (let i = 0; i < 60 && state().preview === voice.id; i++) await delay(100);
  assert.equal(state().preview, null, "voice did not finish playing");
  windowAction("preview", voice.id);
  windowAction("stop");
  assert.equal(state().preview, null);
  windowAction("go","character","甲");
  assert.deepEqual(state().assets,[voice.id]);
  assert.deepEqual(state().voices,[voice.id]);
  assert.equal(state().memory.document.path, profile.path);
  windowAction("preview",voice.id);
  assert.equal(state().preview,voice.id);
  windowAction("search", "hide all media");
  assert.equal(state().preview, null, "filtering out the voice should stop the preview");
  windowAction("search", "");
  edit("asset","pick",voice.id);
  const moved=edit("asset","archive",shot.id,"-a","final");
  edit("asset","pick",moved.id);
  edit("srt","set",moved.id,"--auto","--text","第一句\n第二句");
  windowAction("go","selects","--act","final");
  assert.deepEqual(state().assets,[moved.id]);
  windowAction("preview", moved.id);
  await checkVideo(moved.id);
  windowAction("search", "no matching video");
  assert.equal(state().video, null, "filter should release the video");
  windowAction("search", "");
  edit("cut","append",moved.id);
  edit("cut","append",voice.id);
  const cut=edit("cut","show").cut;
  assert.equal(cut.clips.length,3);
  const awaitTransport = async condition => {
    for (let i = 0; i < 80; i++) {
      const transport = state().transport;
      if (condition(transport)) return transport;
      await delay(60);
    }
    assert.fail("Transport did not reach " + condition + " · " + JSON.stringify(state().transport));
  };
  // These short cuts fit in one window on every supported viewport. Check
  // actual DOM mounts against CLI data without assuming a platform's scale.
  function checkTimeline(transport, grouped = false) {
    const { timeline, sections, clips } = transport;
    const acts = sections.filter(s => s.durationSec > 0).length;
    assert.equal(timeline.totalClips, clips.length);
    assert.equal(timeline.totalActs, acts);
    assert.ok(timeline.totalCues > 0);
    assert.equal(timeline.mountedClips, grouped ? 0 : clips.length);
    assert.equal(timeline.mountedCues, grouped ? 0 : timeline.totalCues);
    assert.equal(timeline.mountedActs, acts);
    assert.ok(timeline.pixelsPerSecond > 0);
    assert.ok(timeline.startSec <= transport.playhead && transport.playhead <= timeline.endSec);
  }
  windowAction("go","cut");
  assert.throws(() => windowAction("select","unknown"), /unknown clip id/);
  windowAction("select",cut.clips[0].id);
  windowAction("seek","0.5");
  assert.equal(state().transport.subtitle,"第一句");
  checkTimeline(state().transport);
  assert.deepEqual(state().transport.clips,cut.clips.map(c => c.id));
  assert.deepEqual(state().transport.active, { v1:cut.clips[0].id, a1:cut.clips[1].id, a2:cut.clips[2].id });
  assert.equal(state().transport.selectedClipId,cut.clips[0].id);
  const baseId = cut.clips[0].id;
  const layerPng = join(tmp, "badge.png");
  assert.equal(spawnSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i",
    "color=c=orange@0.5:s=128x96:r=25:d=0.04,format=rgba", layerPng], {stdio:"inherit"}).status, 0);
  const badge = edit("import", layerPng)[0];
  edit("cut", "layer", "add", baseId, badge.id, "--id", "badge", "--x", "70");
  windowAction("layers", "badge");
  assert.equal(state().transport.selectedLayerId, "badge");
  assert.throws(() => windowAction("layers", "gone"), /unknown layer id/);
  const thumbs = join(project, ".mitty/cache/thumbs");
  const cacheReady = () => readdirSync(thumbs).some(name => name.endsWith("_layer.png"));
  for (let i = 0; !cacheReady() && i < 60; i++) await delay(100);
  assert.ok(cacheReady(), "image overlay preview was not generated");
  const cachePng = join(thumbs, readdirSync(thumbs).find(name => name.endsWith("_layer.png")));
  const alpha = spawnSync("ffmpeg", ["-loglevel", "error", "-i", cachePng, "-vf", "alphaextract,scale=1:1",
    "-frames:v", "1", "-f", "rawvideo", "pipe:1"]);
  assert.equal(alpha.status, 0);
  assert.ok(Math.abs(alpha.stdout[0] - 127) <= 1, "overlay lost its transparency in the monitor");
  edit("cut", "layer", "set", baseId, "badge", "--manual", "--x", "25");
  edit("cut", "layer", "set", baseId, "badge", "--x", "40", "--scale", "55");
  const badgeState = () => state().transport.layers.find(l => l.id === "badge");
  assert.equal(badgeState().x, 25);
  assert.equal(badgeState().scale, 55);
  assert.deepEqual(badgeState().manual, { x: 25 });
  edit("cut", "layer", "replace", baseId, "badge", moved.id);
  assert.equal(badgeState().assetId, moved.id);
  assert.equal(badgeState().x, 25);
  edit("cut", "layer", "reset", baseId, "badge");
  assert.equal(badgeState().x, 40);
  windowAction("layers", "--close");
  assert.equal(state().transport.selectedLayerId, null);
  windowAction("layers");
  assert.equal(state().transport.selectedLayerId, "badge");
  windowAction("play");
  assert.equal(state().transport.playing,true);
  assert.equal(state().transport.selectedLayerId, null);
  windowAction("pause");
  assert.equal(state().transport.playing,false);
  windowAction("stop");
  assert.equal(state().transport.playhead,0);
  const currentRevision = edit("cut", "show").revision;
  edit("cut","split",cut.clips[0].id,"--at","1.5","--expect",currentRevision);
  assert.throws(() => edit("cut", "delete", cut.clips[0].id, "--expect", currentRevision), /revision conflict/);
  assert.equal(edit("cut","show").cut.clips.length,5);
  assert.equal(state().transport.clips.length,5);
  // A continuous split at 1.5s must not reposition a running decoder.
  windowAction("play");
  const mixed = await awaitTransport(t => t.playhead > 0.5 && t.audio.a2?.time > 0.3);
  for (const track of [mixed.audio.a1, mixed.audio.a2]) {
    assert.equal(track.error, null);
    assert.equal(track.paused, false);
  }
  assert.ok(Math.abs(mixed.audio.a1.time - mixed.audio.a2.time) < 0.3, JSON.stringify(mixed.audio));
  const crossed = await awaitTransport(t => t.playhead > 1.5);
  assert.notEqual(crossed.active.a1, mixed.active.a1);
  assert.equal(crossed.audio.a1.seeks, mixed.audio.a1.seeks);
  windowAction("stop");
  if (hasHomebrewMedia) {
    const parallel = join(tmp, "Parallel");
    windowAction("open", parallel, "--create");
    const second = (...args) => cli("-p", parallel, ...args);
    const [parallelVideo] = second("import", original);
    second("index");
    second("ui", "go", "cut");
    windowAction("open", project);
    const initial = state();
    assert.deepEqual(initial.projects, [
      { root: project, active: true, busy: false }, { root: parallel, active: false, busy: false },
    ]);
    assert.equal(second("ui", "state").projectRoot, parallel);
    assert.throws(() => second("ui", "play"), /ui open/);
    assert.throws(() => second("ui", "preview", parallelVideo.id), /ui open/);
    const gate = join(tmp, "ffmpeg");
    const ffmpeg = ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"].find(existsSync);
    writeFileSync(gate, `#!/bin/sh
for arg do
  if [ "$arg" = "+faststart" ]; then
    touch "$MITTY_TEST_GATE/exporting"
    i=0
    while [ ! -f "$MITTY_TEST_GATE/release" ] && [ "$i" -lt 100 ]; do
      i=$((i + 1))
      sleep 0.05
    done
    break
  fi
done
exec "${ffmpeg}" "$@"
`, { mode: 0o700 });
    const exporter = spawn(bin("mitty-cli"), ["--json", "-p", project, "cut", "export", join(tmp, "out.mp4")],
      { env, stdio: ["ignore", "ignore", "inherit"] });
    const done = new Promise(resolve => exporter.once("exit", resolve));
    try {
      for (let i = 0; i < 160 && !existsSync(join(tmp, "exporting")); i++) await delay(30);
      assert.ok(existsSync(join(tmp, "exporting")), "the controlled export did not start");
      const start = performance.now();
      second("cut", "append", parallelVideo.id);
      const elapsed = performance.now() - start;
      assert.ok(elapsed < 2500, "B waited for the 5s export gate: " + elapsed);
      assert.equal(exporter.exitCode, null);
      console.log("PASS: B edited its cut during A's export in", Math.round(elapsed), "ms");
    } finally {
      writeFileSync(join(tmp, "release"), "");
      await done;
      unlinkSync(gate);
    }
    assert.equal(exporter.exitCode, 0);
    const after = state();
    assert.equal(after.projectRoot, project);
    assert.deepEqual(after.nav, initial.nav);
    assert.equal(after.transport.playhead, initial.transport.playhead);
    assert.equal(after.transport.selectedClipId, initial.transport.selectedClipId);
    const other = second("ui", "state");
    assert.equal(other.transport.clips.length, 2);
    assert.equal(other.transport.canUndo, true);
    second("ui", "close");
    windowAction("forget", parallel);
    assert.equal(state().projectRoot, project);
  } else edit("cut","export",join(tmp,"out.mp4"));
  assert.ok(existsSync(join(tmp,"out.mp4")));
  const terminal = (...args) => windowAction("terminal", ...args);
  const modes = cli("schema", "ui", "terminal").cli.arguments;
  assert.deepEqual(modes.find(a => a.name === "mode").values, ["show", "hide", "list", "new", "select", "rename", "close"]);
  assert.ok(!modes.some(a => a.name === "theme"));
  terminal("hide", "--width", "360");
  assert.deepEqual(terminal("list"), {
    visible: false, width: 360, activeTab: 1, tabs: [{ id: 1, name: "Terminal 1", status: "running" }],
  });
  const second = terminal("new", "--name", "Claude Code");
  assert.equal(second.visible, true);
  assert.equal(second.activeTab, 2);
  assert.deepEqual(second.tabs.map(t => t.name), ["Terminal 1", "Claude Code"]);
  assert.equal(terminal("rename", "--tab", "1", "--name", "  分镜  ").activeTab, 2);
  assert.equal(terminal("list").tabs[0].name, "分镜");
  assert.throws(() => terminal("--input", "disabled", "--tab", "2"), /terminal input is off/);
  assert.throws(() => terminal("close"), /specify --tab/);
  assert.throws(() => terminal("new", "--tab", "1"), /--tab requires/);
  assert.throws(() => terminal("select", "--tab", "80"), /unknown terminal tab/);
  assert.throws(() => terminal("rename", "--name", "  "), /terminal name/);
  assert.throws(() => terminal("rename", "--tab", "2"), /terminal name/);
  assert.throws(() => terminal("list", "--width", "450"), /list cannot/);
  assert.equal(terminal("new").activeTab, 3);
  assert.equal(terminal("select", "--tab", "2").activeTab, 2);
  assert.equal(terminal("close", "--tab", "2").activeTab, 3);
  assert.throws(() => terminal("select", "--tab", "2"), /unknown terminal tab/);
  assert.deepEqual(terminal("list").tabs.map(t => t.id), [1, 3]);
  assert.equal(terminal("close", "--tab", "1").activeTab, 3);
  assert.equal(terminal("close", "--tab", "3").activeTab, null);
  assert.equal(state().terminalReady, false);
  assert.deepEqual(terminal("show").tabs, []);
  assert.equal(terminal("new").activeTab, 4);
  assert.equal(terminal("rename", "--name", "Codex").tabs[0].name, "Codex");
  terminal("hide");
  assert.equal(terminal("show").activeTab, 4);
  assert.equal(terminal("new").activeTab, 5);
  console.log("PASS: tab creation, stable IDs, rename, visibility, close, invalid requests, input disabled");
  // The editable per-act cuts and the old episode cut are separate files.
  const originalVersion = edit("cut","show").revision;
  const verifyScope = async (scope, length) => {
    for (let i = 0; i < 50; i++) {
      const transport = state().transport;
      if (transport?.scope === scope && transport.clips.length === length) return transport;
      await delay(50);
    }
    assert.fail(JSON.stringify(state()));
  };
  edit("cut","append",moved.id,"-a","final");
  edit("cut","append",voice.id,"-a","act-01");
  windowAction("go","cut","-a","final");
  const editableAct = await verifyScope("act",2);
  assert.equal(editableAct.act,"final");
  checkTimeline(editableAct);
  windowAction("play");
  const running = await awaitTransport(t => t.playhead > 0.35);
  assert.equal(running.backend, "webview");
  const later = await awaitTransport(t => t.playhead > 1.2);
  assert.equal(later.audio.a1.error, null);
  assert.ok(later.audio.a1.time > running.audio.a1.time);
  assert.ok(Math.abs(later.audio.a1.time - later.playhead) < 0.3);
  assert.equal(later.audio.a1.seeks, running.audio.a1.seeks);
  windowAction("pause");
  const paused = state().transport;
  assert.equal(paused.audio.a1.paused, true);
  await delay(220);
  assert.equal(state().transport.playhead, paused.playhead);
  // A level above the original goes through a gain node and keeps playing.
  edit("cut", "volume", paused.active.a1, "--db", "6", "-a", "final");
  await awaitTransport(t => t.audio.a1?.gain > 1.99 && t.audio.a1.gain < 2);
  windowAction("play");
  const louder = await awaitTransport(t => t.playhead > paused.playhead + 0.15);
  assert.equal(louder.audio.a1.error, null);
  assert.ok(louder.audio.a1.time > paused.audio.a1.time);
  windowAction("seek", "0.25");
  const resumed = await awaitTransport(t => t.playhead > 0.4 && t.playhead < 1.2);
  assert.equal(resumed.audio.a1.paused, false);
  assert.ok(resumed.audio.a1.time < 1.5);
  assert.ok(resumed.audio.a1.seeks > later.audio.a1.seeks);
  windowAction("stop");

  // The source player sits over the monitor and leaves the cut where it was.
  windowAction("seek", "0.5");
  const sourceAt = async condition => {
    for (let i = 0; i < 60; i++) {
      const current = state();
      if (current.transport.source && condition(current.transport.source, current)) return current;
      await delay(80);
    }
    assert.fail(JSON.stringify(state().transport));
  };
  windowAction("preview", moved.id);
  await checkVideo(moved.id);
  windowAction("pause");
  const heldSource = await sourceAt(s => !s.playing);
  assert.equal(heldSource.transport.source.kind, "video");
  assert.equal(heldSource.preview, moved.id);
  assert.equal(heldSource.video.paused, true);
  assert.equal(heldSource.transport.playhead, 0.5);
  const switchProject = join(tmp, "Switch test");
  const heldTabs = terminal("list").tabs.map(t => t.id);
  windowAction("open", switchProject, "--create");
  assert.equal(state().actTab, "storyboard");
  windowAction("open", project);
  const restoredSource = await sourceAt(s => !s.playing && s.id === moved.id);
  assert.equal(restoredSource.transport.playhead, 0.5);
  assert.equal(restoredSource.transport.timeline.pixelsPerSecond, heldSource.transport.timeline.pixelsPerSecond);
  assert.deepEqual(terminal("list").tabs.map(t => t.id), heldTabs);
  assert.ok(Math.abs(restoredSource.transport.source.time - heldSource.transport.source.time) < 0.15);
  windowAction("open", switchProject);
  windowAction("close");
  assert.equal(state().projectRoot, project);
  console.log("PASS: tab switching retains the paused source, cut position, zoom and terminals");
  windowAction("preview", moved.id);
  await sourceAt(s => s.playing && s.time >= heldSource.transport.source.time);
  assert.throws(() => windowAction("preview", "missing"), /outside this cut/);
  edit("asset", "pick", voice.id);
  windowAction("preview", voice.id);
  const heard = await sourceAt(s => s.kind === "audio" && s.playing && s.time > 0.25);
  assert.equal(heard.preview, voice.id);
  assert.equal(heard.video, null, "one source plays at a time");
  // Another clip plays without opening it, including its own sound.
  windowAction("preview", "episodes/ep-01/acts/act-01/cut.yaml");
  const nestedSource = await sourceAt(s => s.kind === "clip" && s.playing && s.time > 0.3);
  assert.equal(nestedSource.transport.act, "final");
  assert.equal(nestedSource.transport.playing, false);
  assert.equal(nestedSource.transport.playhead, 0.5);
  windowAction("play");
  assert.equal(state().transport.source, null, "the cut takes the monitor back");
  windowAction("stop");
  console.log("PASS: video, voice and clip previews over the monitor");

  windowAction("go","cut","--scope","episode");
  let assembly = await verifyScope("episode",3);
  assert.deepEqual(assembly.sections.map(s => s.act),["act-01","final"]);
  assert.equal(assembly.act, "act-01");
  checkTimeline(assembly, true);
  windowAction("seek", String(assembly.sections[1].startSec - 0.4));
  windowAction("play");
  await awaitTransport(t => t.act === "final" && t.audio.a1?.time > 0.2);
  windowAction("preview", moved.id);
  await checkVideo(moved.id);
  const beforeClose = state().transport;
  assert.equal(beforeClose.playing, false);
  assert.equal(beforeClose.audio.a1.paused, true);
  windowAction("stop");
  assert.equal(state().video, null);
  assert.equal(state().transport.playhead, beforeClose.playhead);
  windowAction("stop");
  assert.deepEqual(readdirSync(legacyDir), [legacyName], "imports and playback must leave the old video cache alone");
  console.log("PASS: original 1280×720 playback despite a legacy 540p preview, dual audio clocks, split and act boundaries, pause, resume and seek");
  assert.throws(() => windowAction("layers"), /open a clip/);
  edit("act","order","final","act-01");
  for (let i=0; i<50 && state().transport?.sections[0]?.act !== "final"; i++) await delay(50);
  assembly = await verifyScope("episode",3);
  assert.equal(assembly.act, "final");
  assert.deepEqual(state().tree[0].acts.map(a => a.name),["final","act-01"]);
  windowAction("seek",String(assembly.sections[1].startSec + 0.04));
  assert.equal(state().transport.act,"act-01");
  // Selecting through the CLI expands all four lanes without seeking.
  windowAction("select", assembly.clips[0]);
  const expanded = await awaitTransport(t => t.selectedClipId === assembly.clips[0]);
  checkTimeline(expanded);
  assert.equal(expanded.act, "act-01");
  // No explicit act means follow the episode playhead, even if the most
  // recently edited act was a different one.
  windowAction("go","cut","--scope","act");
  assert.equal((await verifyScope("act",1)).act,"act-01");
  assert.equal(edit("cut","show","--scope","original").revision,originalVersion);
  windowAction("go","cut","--scope","original");
  assert.equal((await verifyScope("original",5)).clips.length,5);
  windowAction("go","cut","--scope","act","-a","final");
  await verifyScope("act",2);

  // A group plays its clips from their own timelines. Open it, play across
  // both, edit one inside while the group is on screen, then release them.
  const lengths = Object.fromEntries(edit("clip","list").clips.map(c => [c.name, c.durationSec]));
  assert.deepEqual(edit("clip","group","act-01","final","--as","合集"), { clip: "合集" });
  assert.deepEqual(state().tree[0].acts.map(a => a.name),["合集","final","act-01"]);
  windowAction("go","cut","-c","合集");
  const nested = await verifyScope("act",4);
  assert.ok(Math.abs(nested.duration - lengths.final - lengths["act-01"]) < 0.001);
  assert.deepEqual(nested.problems, []);
  assert.notEqual(nested.picture, nested.active.v1);
  assert.throws(() => windowAction("layers"), /open the nested clip/);
  assert.throws(() => edit("clip","insert","合集","--into","final"), /cannot contain itself/);
  windowAction("play");
  const inner = await awaitTransport(t => t.playhead > 0.5);
  assert.equal(inner.audio.a1.error, null);
  assert.ok(Math.abs(inner.audio.a1.time - inner.playhead) < 0.3);
  windowAction("pause");
  windowAction("seek", String(lengths.final + 0.1));
  const following = await awaitTransport(t => t.active.a1 !== inner.active.a1);
  assert.equal(following.picture, null);
  const added = edit("cut","append",moved.id,"-c","act-01").cut.clips.at(-1).id;
  const grown = await awaitTransport(t => t.duration > nested.duration + 0.5);
  assert.ok(Math.abs(grown.duration - lengths.final - edit("clip","list").clips.find(c => c.name === "act-01").durationSec) < 0.001);
  edit("cut","delete",added,"-c","act-01");
  await awaitTransport(t => Math.abs(t.duration - nested.duration) < 0.001);
  assert.deepEqual(edit("clip","ungroup","合集"), { children: ["final","act-01"], removed: true });
  assert.deepEqual(state().tree[0].acts.map(a => a.name),["final","act-01"]);
  assert.notEqual(state().nav.act, "合集", "the removed group must not stay on screen");
  console.log("PASS: grouped clips, nested playback, live edits inside a group and ungrouping");
  windowAction("go","cut","-c","final");
  await verifyScope("act",2);
  edit("act","rename","final","结尾");
  assert.equal((await verifyScope("act",2)).act,"结尾");
  assert.deepEqual(edit("act","list"),["结尾","act-01"]);
  windowAction("go","draft","--act","结尾");
  assert.equal(state().nav.act, "结尾");
  edit("episode","create","ep-02");
  const branch = id => state().tree.find(e => e.id === id);
  const actOpen = (ep, name) => branch(ep).acts.find(a => a.name === name).expanded;
  assert.equal(branch("ep-02").expanded, false);
  windowAction("go", "draft", "-e", "ep-01", "-a", "act-01");
  windowAction("expand", "-e", "ep-02", "-a", "act-01");
  assert.equal(branch("ep-01").expanded, true);
  assert.equal(branch("ep-02").expanded, true);
  assert.equal(state().nav.episodeId, "ep-01");
  edit("act", "rename", "act-01", "开场", "-e", "ep-02");
  assert.equal(actOpen("ep-02", "开场"), true);
  assert.equal(state().nav.act, "act-01");
  assert.equal(state().target, "act-01");
  windowAction("collapse", "-e", "ep-02");
  assert.equal(actOpen("ep-02", "开场"), true);
  windowAction("go", "selects", "-e", "ep-02", "-a", "开场");
  assert.equal(state().episode, "ep-02");
  assert.equal(branch("ep-02").expanded, true);
  assert.equal(state().actTab, "selects");
  assert.deepEqual(state().assets, []);
  const poolInputs = edit("import", "-e", "ep-02", layerPng, layerPng);
  assert.ok(poolInputs.every(a => a.relPath.startsWith("episodes/ep-02/generations/")));
  windowAction("go", "pool", "-e", "ep-02", "unassigned");
  const poolIds = poolInputs.map(a => a.id).sort();
  await checkPool(poolIds);
  const [v1, v2] = edit("pool", "list", "-e", "ep-02");
  edit("pool", "edit", v2.assetId, "-e", "ep-02", "--title", "Night city", "--model", "Example", "--group", String(v1.number));
  await checkPool([v1.assetId]);
  windowAction("search", "Night city");
  await checkPool([v2.assetId]);
  windowAction("search", "");
  edit("pool", "edit", v2.assetId, "-e", "ep-02", "--group", String(v2.number));
  await checkPool(poolIds);
  const numbered = edit("pool", "list", "-e", "ep-02");
  assert.equal(numbered[1].number, v2.number);
  assert.equal(numbered[1].title, "Night city");
  console.log("PASS: unassigned episode media, live version stacking, version search and stable numbers");
  windowAction("go", "cut", "-e", "ep-02");
  assert.deepEqual(state().transport.clips, []);
  windowAction("go", "generations");
  windowAction("target", "结尾", "-e", "ep-01");
  assert.equal(state().episode, "ep-01");
  assert.equal(state().target, "结尾");
  windowAction("go", "draft", "-e", "ep-01", "-a", "结尾");
  edit("episode","rename","ep-01","序");
  assert.equal(actOpen("序", "结尾"), true);
  assert.equal(branch("ep-01"), undefined);
  assert.equal(state().nav.episodeId,"序");
  windowAction("go","cut","-e","序");
  assert.equal(state().episode,"序");
  windowAction("go","memory",note);
  await awaitNote(external);
  assert.equal(edit("memory","get",note,"-e","ep-02").content,external.content);
  const refs = edit("import", "--character", "甲", layerPng, layerPng);
  const core = () => edit("asset", "list", "--references", "--character", "甲").map(a => a.id);
  const allIds = refs.map(a => a.id).sort();
  windowAction("go", "character", "甲", "--tab", "all");
  const allMedia = [...allIds, voice.id].sort();
  assert.deepEqual(state().assets.sort(), allMedia, "All places each voice and image on the same canvas");
  const onCanvas = await awaitCanvasProfile();
  async function awaitCanvasProfile() {
    for (let i = 0; i < 55 && !state().memory?.document?.revision; i++) await delay(80);
    return state().memory.document;
  }
  assert.equal(onCanvas.source, profile.source);
  const updatedProfile = edit("memory", "set", profile.path, "--text", "## Identity\n\nUpdated from CLI", "--expect", onCanvas.revision);
  for (let i = 0; i < 55 && state().memory?.document?.revision !== updatedProfile.revision; i++) await delay(80);
  assert.equal(state().memory.document.revision, updatedProfile.revision);
  windowAction("select", voice.id);
  assert.equal(state().selectedId, voice.id);
  windowAction("search", "voice.wav");
  assert.deepEqual(state().assets, [voice.id]);
  windowAction("search", "badge.png");
  assert.deepEqual(state().voices, []);
  assert.throws(() => windowAction("preview", voice.id), /outside this view/);
  windowAction("search", "");
  assert.deepEqual(state().assets.sort(), allMedia);
  windowAction("preview", voice.id);
  assert.equal(state().preview, voice.id);
  windowAction("stop");
  assert.equal(state().preview, null);
  console.log("PASS: one All canvas, shared profile revision, media filtering and voice playback");
  windowAction("go", "character", "甲", "--tab", "visuals");
  assert.deepEqual(core().sort(), allIds);
  const tagged = (...filters) => edit("asset", "list", "--references", "--character", "甲",
    ...filters.flatMap(pair => ["--tag", pair]));
  edit("asset", "tag", refs[0].id, "画风", "动漫");
  edit("asset", "tag", refs[0].id, "view", "side profile");
  edit("asset", "tag", refs[1].id, "画风", "真人");
  assert.deepEqual(tagged("画风=动漫", "view=side profile").map(a => a.id), [refs[0].id]);
  assert.deepEqual(tagged("画风=真人", "view=side profile"), []);
  windowAction("search", "动漫");
  for (let i = 0; i < 40 && state().assets.length !== 1; i++) await delay(50);
  assert.deepEqual(state().assets, [refs[0].id]);
  edit("asset", "tag", refs[0].id, "画风", "真人");
  for (let i = 0; i < 40 && state().assets.length; i++) await delay(50);
  assert.deepEqual(state().assets, [], "the existing media filter follows connected tag edits");
  windowAction("search", "");
  edit("asset", "untag", refs[0].id, "view");
  assert.deepEqual(tagged("画风=真人").map(a => a.id).sort(), allIds);
  assert.deepEqual(tagged("view=side profile"), []);
  edit("asset", "reject", refs[0].id);
  assert.deepEqual(tagged("画风=真人").map(a => a.id), [refs[1].id]);
  console.log("PASS: per-image tags, connected updates, intersection and Core filtering");
  assert.deepEqual(core(), [refs[1].id]);
  assert.deepEqual(state().assets.sort(), allIds, "rejected cards must remain on the canvas");
  edit("asset", "reject", refs[1].id);
  assert.deepEqual(core(), []);
  const review = edit("asset", "list", "--character", "甲", "--include-rejected", "--kind", "image");
  assert.equal(review.length, 2);
  assert.ok(review.every(a => a.referenceRejected));
  assert.deepEqual(edit("asset", "list", "--character", "甲").map(a => a.id), [voice.id]);
  windowAction("go", "ideas");
  const emptyIdeas = edit("ideas", "get");
  assert.equal(state().ideas.boardId, "inbox");
  assert.equal(existsSync(join(project, "ideas", "boards.json")), false);
  const [idea] = edit("ideas", "import", layerPng);
  assert.deepEqual(edit("ideas", "media").map(a => a.id), [idea.id]);
  assert.equal(edit("asset", "list").some(a => a.id === idea.id), false);
  assert.equal(edit("asset", "list", "--references").some(a => a.id === idea.id), false);
  const ideas = [{ ...emptyIdeas.boards[0], cards: [
    { id: "art", mediaPath: idea.relPath, text: "Study", x: 8, y: 4, width: 300, height: 200, color: "" },
    { id: "note", text: "临时想法", x: 360, y: 80, width: 210, height: 180, color: "#fff2bb" },
  ], links: [{ id: "a", from: "note", to: "art" }] },
  { id: "sky", name: "Skyline", cards: [], links: [], strokes: [] }];
  const updatedIdeas = edit("ideas", "set", "--text", JSON.stringify(ideas), "--expect", emptyIdeas.revision);
  for (let i = 0; i < 55 && state().ideas?.revision !== updatedIdeas.revision; i++) await delay(80);
  assert.deepEqual(state().ideas, { boardId: "inbox", boardCount: 2, cardCount: 2,
    dirty: false, conflict: false, error: null, revision: updatedIdeas.revision });
  windowAction("search", "Study");
  assert.equal(state().search, "Study");
  assert.throws(() => edit("ideas", "set", "--text", JSON.stringify(ideas), "--expect", emptyIdeas.revision), /revision conflict/);
  windowAction("go", "character", "甲", "--tab", "visuals");
  assert.equal(state().ideas, null);
  assert.deepEqual(state().assets.sort(), allIds);
  windowAction("go", "ideas");
  assert.equal(state().ideas.cardCount, 2);
  assert.equal(state().search, "");
  console.log("PASS: project Ideas stay separate from production media and follow connected edits");
  windowAction("close");
  assert.equal(state().projectRoot,null);
  assert.equal(edit("status").stats.watching,false);
  assert.deepEqual(core(), []);
  assert.equal(edit("ideas", "get").revision, updatedIdeas.revision);
  const otherProject = join(tmp, "A different film");
  windowAction("open", otherProject, "--create");
  assert.deepEqual(terminal("list").tabs.map(t => [t.id, t.name]), [[1, "Terminal 1"]]);
  assert.deepEqual(state().tree, defaultTree);
  assert.deepEqual(state().library,{query:"",kind:null,collapsed:[],count:0});
  windowAction("go", "ideas");
  assert.equal(state().ideas.boardCount, 1);
  assert.equal(state().ideas.cardCount, 0);
  assert.deepEqual(cli("--active", "ideas", "media"), []);
  windowAction("go","memory");
  assert.deepEqual(state().memory.expanded, ["."]);
  assert.deepEqual(cli("--active", "memory", "list").entries, []);
  windowAction("close");
  windowAction("forget",otherProject);
  await checkClipPools(layerPng);
  windowAction("open",project);
  windowAction("go", "ideas");
  assert.equal(state().ideas.revision, updatedIdeas.revision);
  assert.equal(state().ideas.cardCount, 2);
  assert.deepEqual(core(), []);
  edit("asset", "restore", refs[1].id);
  assert.deepEqual(core(), [refs[1].id]);
  console.log("PASS: reference filtering, canvas visibility, empty selections, persistence and restoration");
  windowAction("go","memory",note);
  await awaitNote(external);
  windowAction("go", "description", "-e", "序");
  await awaitDescription(edit("description", "get", "-e", "序"), "序");
  windowAction("go", "description", "-e", "序", "-a", "act-01");
  await awaitDescription(edit("description", "get", "-e", "序", "-a", "act-01"), "序", "act-01");
  assert.equal(edit("description", "get", "-e", "序", "-a", "act-01").content, changedAct.content);
  console.log("PASS: episode and act descriptions, file watching, revisions, rename and reopen");
  assert.deepEqual(edit("act","list","-e","序"),["结尾","act-01"]);
  windowAction("go","cut","-e","序","--scope","episode");
  assert.equal((await verifyScope("episode",3)).act,"结尾");
  const reopened = edit("cut","show","-e","序").cut.clips;
  assert.equal(reopened.length, 5);
  assert.equal(reopened[0].composition.layers[0].id, "badge");
  assert.equal(reopened[0].composition.layers[0].layout.x, 40);
  assert.equal(reopened[0].composition.layers[0].assetRelPath, reopened[0].assetRelPath);
  windowAction("close");
  windowAction("forget",switchProject);
  windowAction("forget",project);
  assert.equal(windowAction("recent").length,0);
  windowAction("quit");
  for (let i = 0; app.exitCode === null && i < 50; i++) await delay(100);
  assert.equal(app.exitCode, 0, "desktop did not exit cleanly");
  console.log("PASS: open, nested episodes and acts, live sync, project memory, library filters, locations, props, views, original video playback, picks, act order, scoped timelines, layers, transport, export, close, reopen, quit");

  // Test the self-contained CLI's cold-start path in the same private profile.
  // Only address this test's fresh project and opt-in shell.
  const cold = windowAction("launch", "--allow-terminal-input");
  try {
    assert.equal(cold.terminalInput, true);
    assert.notEqual(cold.desktopPid, app.pid);
    assert.equal(cold.projectRoot, null);
    windowAction("open", project);
    assert.equal(cli("--active", "status").stats.watching, true);
    const waitStatus = async (id, status) => {
      for (let i = 0; i < 80; i++) {
        if (terminal("list").tabs.find(tab => tab.id === id)?.status === status) return;
        await delay(100);
      }
      assert.fail("terminal " + id + " did not reach " + status + ": " + JSON.stringify(terminal("list")));
    };
    const checkFile = async (file, value) => {
      const path = join(project, file);
      for (let i = 0; i < 80; i++) {
        if (existsSync(path) && readFileSync(path, "utf8").trim() === value) return;
        await delay(100);
      }
      assert.fail(file + " did not contain " + value);
    };
    const windows = process.platform === "win32";
    // Run the CLI from the real PTY while a different project is in front.
    if (!windows) {
      windowAction("open", switchProject);
      await waitStatus(1, "running");
      windowAction("open", project);
      const inB = (...args) => cli("-p", switchProject, "ui", ...args);
      const cliPath = "'" + bin("mitty-cli").replaceAll("'", "'\\''") + "'";
      inB("terminal", "--input", cliPath + " --active status > owner.json && " +
        cliPath + " ui state > ui-owner.json && touch done.txt", "--enter");
      for (let i = 0; i < 100 && !existsSync(join(switchProject, "done.txt")); i++) await delay(80);
      for (const output of ["owner.json", "ui-owner.json"]) {
        assert.equal(JSON.parse(readFileSync(join(switchProject, output), "utf8")).data.projectRoot, switchProject);
      }
      assert.equal(state().projectRoot, project);
      inB("close");
      const stale = spawnSync(bin("mitty-cli"), ["--active", "status"], {
        env: { ...env, MITTY_PROJECT: switchProject }, encoding: "utf8",
      });
      assert.notEqual(stale.status, 0, "a closed PTY owner must never fall back to the foreground");
      const explicit = spawnSync(bin("mitty-cli"), ["-p", project, "status"], {
        env: { ...env, MITTY_PROJECT: switchProject }, encoding: "utf8",
      });
      assert.equal(JSON.parse(explicit.stdout).data.projectRoot, project);
      console.log("PASS: PTY --active and implicit UI routing, explicit override and closed-owner refusal");
    }
    const print = file => windows
      ? "Set-Content -Encoding ascii -Path " + file + " -Value $mittyTab"
      : "printf '%s' \"$mittyTab\" > " + file;
    await waitStatus(1, "running");
    terminal("--input", windows ? "$mittyTab='first'" : "mittyTab='first'", "--enter");
    terminal("new", "--name", "Second");
    await waitStatus(2, "running");
    terminal("--input", windows ? "$mittyTab='second'" : "mittyTab='second'", "--enter");
    terminal("rename", "--tab", "1", "--name", "First");
    terminal("hide");
    terminal("--tab", "1", "--input", print("first.txt"), "--enter");
    terminal("--input", print("second.txt"), "--enter");
    await checkFile("first.txt", "first");
    await checkFile("second.txt", "second");
    assert.equal(terminal("list").visible, false);
    assert.equal(terminal("list").activeTab, 2);
    terminal("select", "--tab", "1");
    // Start a job, switch away and close the other tab while the first is busy.
    terminal("--input", (windows ? "Start-Sleep -Seconds 1; " : "sleep 1; ") + print("delayed.txt"), "--enter");
    terminal("select", "--tab", "2");
    terminal("close", "--tab", "2");
    await checkFile("delayed.txt", "first");
    assert.throws(() => terminal("--tab", "2", "--input", "ignored"), /unknown terminal tab/);
    terminal("--input", print("survivor.txt"), "--enter");
    await checkFile("survivor.txt", "first");
    terminal("new");
    await waitStatus(3, "running");
    terminal("--input", "exit", "--enter");
    await waitStatus(3, "exited");
    assert.equal(state().terminalReady, false);
    assert.throws(() => terminal("--input", "ignored"), /terminal is not running/);
    assert.equal(terminal("select", "--tab", "1").activeTab, 1);
    assert.equal(state().terminalReady, true);
    assert.deepEqual(state().terminal, terminal("list"));
    console.log("PASS: independent live PTYs, targeted background input, preserved state, exit and readiness");

    if (process.platform === "darwin") {
      // Two silent AAC takes, a continuous split, and a silent WAV spanning
      // the gap. Use the real macOS player in the isolated hidden window.
      const scope = ["-e", "序", "-a", "结尾"];
      const [first] = edit("cut", "show", ...scope).cut.clips;
      edit("cut", "split", first.id, "--at", "1.5", ...scope);
      edit("cut", "fade", first.id, "--in", "0.5", "--out", "0", ...scope);
      edit("cut", "append", locationClip.id, "--at", "3.5", ...scope);
      edit("cut", "append", voice.id, "--at", "2.25", ...scope);
      windowAction("go", "cut", ...scope);
      await verifyScope("act", 7);
      const nativeAt = (condition, backend = "native") => awaitTransport(t => {
        assert.equal(t.backend, backend, JSON.stringify(t.native));
        if (backend === "native") assert.equal(t.monitor, null);
        assert.deepEqual(t.audio, { a1: null, a2: null });
        return t.native?.status === "ready" && condition(t, t.native);
      });
      await nativeAt((t, p) => !p.playing);
      windowAction("play");
      await nativeAt((t, p) => p.playing && t.playhead > 0.15);
      windowAction("open", switchProject);
      await delay(150);
      windowAction("open", project);
      const tabPaused = await nativeAt((t, p) => !t.playing && !p.playing);
      assert.ok(tabPaused.playhead > 0);
      await delay(120);
      assert.equal(state().transport.playhead, tabPaused.playhead);
      windowAction("play");
      await nativeAt((t, p) => p.playing && t.playhead > tabPaused.playhead);
      cli("-p", switchProject, "ui", "close");
      await nativeAt((t, p) => t.playing && p.playing && t.playhead > tabPaused.playhead + 0.15);
      windowAction("stop");
      await nativeAt((t, p) => !p.playing && !t.playing);
      console.log("PASS: switching pauses native playback and closing a background project leaves it running");
      // The WebView reads each waveform through the real command, not the indexed bars.
      const sounds = edit("cut", "show", ...scope).cut.clips.filter(c => c.track !== "v1").length;
      await nativeAt(t => t.timeline.detailedWaveforms === sounds);
      console.log(`PASS: ${sounds} detailed waveforms from the desktop command`);
      windowAction("seek", "0.25");
      const before = await nativeAt((t, p) => !p.playing && p.seq > 0 && Math.abs(p.time - 0.25) < 0.01);
      assert.deepEqual([before.native.width, before.native.height], [1280, 720]);
      assert.equal(before.videoOpacity, 0.5);
      assert.equal(before.subtitle, "第一句");
      // A new native session starts at seq 0. V1 opacity must change without
      // reopening or seeking. An audible-track edit must replace the mix.
      for (const fade of [1, 0.5]) {
        edit("cut", "fade", first.id, "--in", String(fade), "--out", "0", ...scope);
        const updated = await nativeAt(t => t.videoOpacity === 0.25 / fade);
        assert.equal(updated.native.seq, before.native.seq);
        assert.equal(updated.native.seeks, before.native.seeks);
        assert.equal(updated.playhead, before.playhead);
      }
      edit("cut", "fade", before.active.a1, "--in", "0.5", "--out", "0", ...scope);
      await nativeAt((t, p) => !p.playing && p.seq === 0 && Math.abs(p.time - 0.25) < 0.01);
      // The volume of a linked picture belongs to its sound and also replaces the mix.
      windowAction("seek", "0.3");
      await nativeAt((t, p) => p.seq > 0 && Math.abs(p.time - 0.3) < 0.01);
      edit("cut", "volume", first.id, "--db", "9", ...scope);
      assert.equal(edit("cut", "show", ...scope).cut.clips.find(c => c.id === before.active.a1).volumeDb, 9);
      const start = await nativeAt((t, p) => !p.playing && p.seq === 0 && Math.abs(p.time - 0.3) < 0.01);
      console.log("PASS: picture fades retain the native session and A1 fades and volumes replace the silent mix");
      windowAction("play");
      const moving = await nativeAt((t, p) => p.playing && p.time > 0.55);
      assert.ok(Math.abs(moving.native.time - moving.playhead) < 0.25);
      windowAction("pause");
      const held = await nativeAt((t, p) => !p.playing && !t.playing);
      await delay(180);
      assert.equal(state().transport.playhead, held.playhead);
      windowAction("play");
      const split = await nativeAt((t, p) => p.playing && p.time > 1.6);
      assert.notEqual(split.active.a1, start.active.a1);
      assert.equal(split.native.seeks, start.native.seeks);
      const gap = await nativeAt((t, p) => p.time > 3 && !t.active.v1 && !t.active.a1 && t.active.a2);
      assert.equal(gap.videoOpacity, 0);
      const next = await nativeAt((t, p) => p.time > 3.6 && t.active.a1 && t.active.a2);
      assert.equal(next.native.seeks, start.native.seeks);
      assert.ok(Math.abs(next.native.time - next.playhead) < 0.25);

      windowAction("seek", "2.25");
      windowAction("seek", "0.5");
      const sought = await nativeAt((t, p) => p.playing && p.time > 0.6 && p.time < 1.5);
      assert.ok(sought.native.seeks > next.native.seeks);
      windowAction("seek", String(sought.duration - 0.35));
      await nativeAt((t, p) => !t.playing && !p.playing && t.playhead === 0 && p.time < 0.01);
      windowAction("play");
      await nativeAt((t, p) => p.playing && p.time > 0.1 && p.time < 1);
      windowAction("stop");
      await nativeAt((t, p) => !p.playing && p.time < 0.01 && t.playhead === 0);

      // The native player opens nested clips itself, including their voices.
      edit("clip", "group", "结尾", "act-01", "--as", "合集", "-e", "序");
      windowAction("go", "cut", "-e", "序", "-c", "合集");
      await verifyScope("act", 4);
      windowAction("seek", "1.25");
      await nativeAt((t, p) => !p.playing && Math.abs(p.time - 1.25) < 0.01 && t.picture !== t.active.v1);
      windowAction("play");
      const through = await nativeAt((t, p) => p.playing && p.time > 1.8);
      assert.ok(Math.abs(through.native.time - through.playhead) < 0.25);
      windowAction("stop");
      edit("clip", "ungroup", "合集", "-e", "序");
      console.log("PASS: native playback through nested clips");

      const originalScope = ["-e", "序", "--scope", "original"];
      windowAction("go", "cut", ...originalScope);
      const layered = await verifyScope("original", 5);
      assert.equal(layered.backend, "native-audio");
      windowAction("layers", "badge");
      edit("cut", "layer", "set", layered.active.v1, "badge", "--x", "46", ...originalScope);
      const adjusted = await nativeAt(t => t.layers.some(l => l.id === "badge" && l.x === 46), "native-audio");
      assert.equal(adjusted.selectedLayerId, "badge");
      windowAction("layers", "--close");
      windowAction("play");
      // The picture can run ahead while the native clock starts. It has to
      // settle on that clock, so wait for the two to agree. A busy machine
      // can reach the end of this short cut first. Play it again then.
      const composite = await nativeAt((t, p) => {
        if (!t.playing) windowAction("play");
        return p.playing && p.time > 0.5 && t.monitor?.time > 0.25 && !t.monitor.paused &&
          Math.abs(t.monitor.time - p.time) < 0.3;
      }, "native-audio");
      assert.equal(composite.selectedLayerId, null);
      assert.equal(composite.monitor.muted, true);
      assert.equal(composite.monitor.error, null);
      const renderer = composite.compositor;
      assert.ok(["webgl2", "dom"].includes(renderer.mode));
      if (renderer.mode === "webgl2") {
        assert.equal(renderer.textures, composite.layers.length);
        assert.ok(renderer.frames > 0 && renderer.uploads >= renderer.textures);
      }
      assert.equal(renderer.predecode.asset, null, "continuous split opened a redundant decoder");
      windowAction("stop");

      // A layered cut with neither audio track has no work for AVFoundation.
      for (const clip of edit("cut", "show", ...originalScope).cut.clips) {
        if (clip.track === "v1") continue;
        if (clip.linkId) edit("cut", "unlink", clip.id, ...originalScope);
        edit("cut", "delete", clip.id, ...originalScope);
      }
      const visual = await verifyScope("original", 2);
      assert.equal(visual.backend, "webview");
      assert.equal(visual.native, null);
      assert.equal(visual.monitor.muted, true);
      windowAction("seek", "0.25");
      edit("cut", "fade", visual.active.v1, "--in", "1", "--out", "0", ...originalScope);
      const faded = await awaitTransport(t => t.videoOpacity === 0.25);
      assert.equal(faded.backend, "webview");
      assert.equal(faded.monitor.muted, true);

      // Invisible WebKit windows can defer decoding, but the same muted
      // standby element should survive the gap and become the next monitor.
      edit("cut", "append", locationClip.id, "--at", "3.5", ...originalScope);
      await verifyScope("original", 4);
      windowAction("seek", "3.25");
      const idle = await awaitTransport(t => !t.active.v1 && t.compositor?.predecode.asset === locationClip.id);
      const standby = idle.compositor.predecode;
      assert.ok(standby.muted && standby.paused);
      windowAction("seek", "3.5");
      const promoted = await awaitTransport(t => t.active.v1 && t.monitor?.readyState >= 2);
      assert.ok(promoted.compositor.predecode.reuses > standby.reuses);
      assert.equal(promoted.compositor.predecode.asset, null);
      console.log("PASS: layered monitor", renderer, "promoted decoder", promoted.compositor.predecode);
      console.log("PASS: native macOS timeline, split, silent mix, gap, replay, native audio under edited layers and video-only fallback");
    }
  } finally {
    if (state().projectRoot) windowAction("close");
    windowAction("quit");
    await delay(300);
  }
} catch (error) {
  failed = true;
  throw error;
} finally {
  if (app.exitCode === null) {
    const ended = new Promise(resolve => app.once("exit", resolve));
    app.kill();
    await ended;
  }
  rmSync(tmp, {recursive:true,force:true});
  const cache = process.platform === "darwin" ? join(homedir(), "Library/Caches")
    : process.platform === "win32" ? process.env.LOCALAPPDATA : process.env.XDG_CACHE_HOME || join(homedir(), ".cache");
  if (cache) {
    const registry = join(cache, "mitty-cli-v1-" + env.MITTY_CLI_PROFILE);
    // A failed assertion forces termination before the test window unregisters.
    // Clean up its private registry without hiding the original assertion.
    if (failed) rmSync(registry, {recursive:true,force:true});
    else if (existsSync(registry)) rmdirSync(registry); // A normal exit must leave it empty.
  }
  // Never leave cargo's normal desktop binary configured as an invisible window.
  const restore = spawnSync("cargo", buildArgs, { stdio: "inherit" });
  assert.equal(restore.status, 0, "failed to restore regular desktop build");
}
