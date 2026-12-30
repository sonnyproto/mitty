# Mitty engine architecture

**Rust decides what an edit means. React decides how the filmmaker interacts with it.** A command from the timeline, the CLI or an agent should produce the same cut given the same inputs. The engine must be usable with the desktop window closed.

## Where a change belongs

| Question | Owner |
| --- | --- |
| Where did the pointer land on a scrolled, zoomed track? | React translates pixels into timeline seconds and captures the gesture. |
| How far can a clip move or trim? Which fades survive? | The [timeline crate](../src-tauri/crates/mitty-timeline/) owns timing constraints. The [edit module](../src-tauri/src/edit.rs) selects linked clips and applies the operation. |
| Which object owns the result? | The [project](../src-tauri/src/project.rs) resolves the target. Each editable cut has its own [history](../src-tauri/src/cut_history.rs). |
| Which stills and directions form a shot plan? | The [storyboard](../src-tauri/src/storyboard.rs) validates and saves each clip’s ordered shots independently of its cut. |
| What does a clip play when it contains other clips? | [Nesting](../src-tauri/src/nesting.rs) resolves the children and flattens them into one program. [Clips](../src-tauri/src/clips.rs) groups, inserts and releases them. |
| Which shots and captions belong to an episode? | [Episode assembly](../src-tauri/src/sequence.rs) reads the top-level clips in order and computes each contribution. |
| Where does a layer appear? | The [composition](../src-tauri/src/layers.rs) resolves placement and order. The desktop maps the result onto its viewport. |
| How should a caption look? | [Subtitle rules](../src-tauri/src/subtitles.rs) define the style. The desktop overlay and [export renderer](../src-tauri/src/media/subtitle_render.rs) each draw at their target resolution. |

Keep an object's data and the operations that protect it together. In Rust, use values, methods and focused modules. Extract a crate when it provides a useful dependency boundary or can be tested on its own. Keep file access, Tauri handles and window state outside pure timing code.

## Project sessions and UI state

The [desktop entry point](../src-tauri/src/lib.rs) registers commands and connects the application lifecycle. The [desktop registry](../src-tauri/src/desktop/mod.rs) maps each canonical project root to one runtime and its terminal sessions. React owns tab order and the foreground selection. Rust never guesses a target from registration order. Reopening a folder through the app selects its existing tab, including when the path uses a symbolic link.

Serialize lifecycle changes separately from registry lookups. Keep startup, shutdown and shell teardown outside the registry lock. Remove a closing project from the registry before shutting down its runtime. Acquire the project's editor lease before discarding an index. A normal refresh keeps the runtime and its undo history alive.

Keep command adapters grouped by responsibility in [desktop](../src-tauri/src/desktop/). Both the desktop and the CLI resolve the current episode through the [project runtime](../src-tauri/src/project.rs). For a write, validate the current folder layout while holding the document lock. After asynchronous work, check the identity of the session that requested it. Closing and reopening the same path creates a different session.

[ProjectRuntime](../src-tauri/src/worker.rs) owns the editor lease and the lifetime of its workers. The [board](../src-tauri/src/worker/board.rs) keeps its revision and data under one lock. [Scanning](../src-tauri/src/worker/scan.rs) discovers assets, [media jobs](../src-tauri/src/worker/processing.rs) manage processing and duration probes, and [file events](../src-tauri/src/worker/watch.rs) keep the index current. Route moves and renames through the [relocation code](../src-tauri/src/worker/relocate.rs) so paths and metadata change together.

All open projects share four import slots, two waveform slots and one shot detection slot. Closing a project cancels its queued work. Other projects keep their workers, file watchers, exports and shells.

### Routing commands and media

The [CLI bridge](../src-tauri/src/bridge.rs) accepts independent connections and [queues commands](../src-tauri/src/bridge/queues.rs) in order per runtime. Opening, closing and quitting share a separate queue so an export cannot block another project's edits or a close confirmation. Resolve a foreground request through React and check the chosen runtime again after waiting. A missing or replaced project fails the request.

The [embedded shell](../src-tauri/src/pty.rs) receives its root in `MITTY_PROJECT`. The [CLI](../src-tauri/src/cli/mod.rs) binds `--active` and implicit project UI actions to that root before calling the bridge. Explicit `-p` takes precedence over the environment. Window commands and ordinary working-directory discovery remain independent. See [CLI project selection](CLI.md#point-codex-at-the-right-project).

Each [project scope](../src/workspace/ProjectScope.ts) binds the API, media URLs, edit counters and portal host to one workspace. Project events carry `{ projectRoot, payload }`. Filter by canonical root before applying the payload. An incoming watcher event can introduce a new asset. A delayed response to a local edit can only patch fields on an existing asset in the same session.

Asset IDs derive from relative paths and can repeat across projects. The snapshot's `projectKey` qualifies [media URLs](../src/mediaUrls.ts) and shared waveform and shot caches. The [media protocol](../src-tauri/src/desktop/protocol.rs) resolves the key before looking up a file. Keep the IDs in authored cuts unchanged.

### Switching and restoring tabs

Each [project view](../src/workspace/ProjectView.tsx) keeps its own snapshot, subscriptions, editors, history and terminals mounted. Background panels use absolute positioning, hidden visibility and `inert` so layout measurements remain available. Only the foreground workspace handles global shortcuts, Ideas paste and drop events, dialogs and playback. Mount overlays within the owning workspace. The terminal and shot visibility preferences are shared across tabs.

[App](../src/App.tsx) commits a switch in one render. Blur the previous field so its pending edit can finish. Block switches during drags, composition and modal interactions. Pause media, release the native surface and GPU resources, and suspend statistics polling in the hidden tab. Restore its focus and playhead when it comes forward. Keep playback paused.

One window-close handler checks each project's pending saves and running activity. On a failed save, keep the window open and reveal the affected project. Ask before closing a project with running exports or terminal programs. Closing one tab keeps the other sessions intact.

The [tab session](../src/workspace/tabSession.ts) stores `{ roots: string[], activeRoot: string | null }` under `mitty:open-projects` in local storage. A null selection preserves the Projects screen. Load the selected root first and retain the saved tab order. Serialize opens through the React commit, giving explicit requests priority over remaining restores. Skip unavailable folders, report failures and continue. Terminal processes and undo stacks live only in the running session.

### Workspace editing

Shared sidebar editing behavior lives in [InlineNameField](../src/components/InlineNameField.tsx). Each owner still decides how a displayed name maps to a stored folder or file. Keep the shared CSS entry point in [styles.css](../src/styles.css) and component rules in [styles](../src/styles/). Preserve import order when moving a rule that overrides an earlier declaration.

The [workspace history controls](../src/workspace/pageHistory.tsx) route buttons and keyboard shortcuts to the active editor. Each editor owns its steps. Text documents group typing and restore the caret. Media canvases keep changes to individual fields, so restoring a pick leaves positions and subtitles intact. The embedded profile on a library canvas takes precedence while its fields have focus. File deletion uses the Trash workflow.

The [clip outline](../src/clipOutline.ts) partitions top-level clips between the main list and Archive. [Clip operations](../src-tauri/src/clips.rs) create or remove an empty `acts/CLIP/.mitty-archived` file under the edit lock. This changes only sidebar visibility. The full order, references, playback and export stay intact. Episode and clip descriptions remain accessible through the CLI and revisioned document editor even though the sidebar omits their links.

[Tree moves](../src-tauri/src/clips/tree.rs) edit clip references and playback order under the project edit lock. The sidebar sends a source, target, their expected parents and an insertion position. Two leaves can become siblings in a new parent. Reordering whole children in a simple timeline uses the same command as the sidebar. Preserve linked pairs, reject cycles and ambiguous shared references, and never reassemble individually edited cuts from a list of names. Keep same-parent edits in cut history. A move that spans documents must not offer a partial undo.

## Clip Generation Pools

Each clip has its own Generation Pool. Imports go to `acts/CLIP/generations/` under the episode. The card’s **+** action appends to the same clip. [Pool](../src-tauri/src/worker/pool.rs) assigns permanent source numbers across the episode using its UUID and a monotonic board counter. Board entries own titles, optional models, manual canvas positions and version membership. The active version is a view preference. A cut or storyboard references the exact file.

Rust derives two lists per source from the path and saved documents.

- `clipIds` controls pool membership. A file under a clip belongs only to its owner. Shared files in `episodes/EP/generations/` or an implicit episode’s `episode-generations/` belong to every clip in that episode that references them directly in its authored timeline, layers or storyboard. Nesting a clip does not inherit its pool. A shared file with no matching references appears in **Unassigned**. Deriving membership never copies or moves files.
- `usedIn` tracks direct references across the project, including Original cuts and other episodes. It drives the **Unused** filter independently of membership.

[usePool](../src/workspace/usePool.ts) refreshes the episode’s rows on pool, cut and storyboard changes. [Pool views](../src/pool.ts) derive per-clip rows and counts, the Unassigned view and the full source list for the Original cut. CLI `pool list` and `pool edit` accept `-c CLIP` to restrict reads and edits to one pool. Omitting it preserves episode-wide access.

Choosing **Move to** and clicking a card’s arrow in **Unassigned** or project-wide **Unsorted** explicitly [moves the file](../src-tauri/src/worker/relocate.rs) into a clip and updates references. Deleting a clip preserves its sources and subtitles in the episode’s shared folder and rewrites surviving references before the clip folder goes to Trash.

## Follow a trim from pointer to disk

Suppose a 12-second clip has a four-second fade in and a five-second fade out. Drag its right edge back to six seconds. The left fade stays at four seconds, leaving two seconds for the right fade. A linked audio clip has its own fade values and source limits.

1. The desktop measures displacement from the drag origin and expresses it in seconds. Each preview starts from the same snapshot so rounding errors cannot accumulate.
2. Rust calculates a tentative edit without changing project files or history. Bound the work in flight and keep only the latest pending pointer position.
3. React displays a reply only while it belongs to the current gesture. Cancellation discards the preview. A late reply cannot replace a newer cut.
4. On release, submit the final intent once, even if its preview has yet to arrive. Rust checks the current project and applies the same timing rules. The committed cut becomes the new view. One undo restores the prior edit.

The [CLI](CLI.md) sends the same editing operations through the running project when connected. Headless commands use the same Rust rules. Session undo history only exists while the project is open in the desktop app.

Right-edge previews use indexed source durations. When a known audio or video asset is still waiting for duration metadata, the first drag resolves its limit and any linked limits through Rust. Preview and commit share an in-memory probe keyed to the original revision, even when the pointer is released early. A failed probe can be retried. Offline clips absent from the index retain the legacy fallback. Keep tests for both indexed and pending sources.

### Long timelines

The [lane index](../src/timelineWindow.ts) belongs to a saved cut. It answers visibility queries in timeline seconds, including clips that start before the viewport and overlap it. During a drag, overlay the changed items on the saved results. A fade changes clip data while leaving the timing index valid. A move or trim can change the geometry of both the selected lane and a linked lane. Keep the scale and scroll width tied to the entire timeline.

Render a margin around the viewport so a small scroll can reuse the mounted items. When several entries collapse onto one pixel, the overview can use a representative item. Keep the selected, focused and moving items available. Only the full cut and Rust playback intervals determine what plays, which object a command edits and what gets exported.

When profiling, compare release builds using the same viewport, zoom, playback backend and disposable project. Include a dense Fit view and a zoomed view of a long cut. Measure mounted items separately from total items. A CLI seek measures command delivery and state updates. Measure first-frame latency separately if the question concerns the decoder.

## Save decisions and derive views

A clip owns its timeline items, links, layer placements and authored captions. An episode owns the order of its clips. Reordering them must leave each file intact. Compute offsets, visible caption intervals and block summaries together when reading the assembly. Include leading gaps and audio tails. Empty clips remain available for ordering.

Keep derived data out of authored cuts, revision hashes for editable files and undo snapshots. For example, an absent subtitle track follows source sidecars. A saved empty track explicitly suppresses them. Opening the editor must preserve this distinction. Keep existing project layouts and unknown compatible fields readable.

### Clips inside clips

There is one kind of object at every size. A shot, a scene and a film are all clips, and a clip is a folder with a `cut.yaml`. The folder still lives under `acts/`, and wire formats still call it `act`, so older projects and scripts keep working.

A timeline contains another clip by reference. The item’s `assetRelPath` points at the child’s `cut.yaml` and it sits on V1 and A1 like a linked take. Nothing is copied, so an edit inside the child appears in every parent. A write that would make a clip contain itself fails, including through other clips.

Keep these two views apart.

| View | Contents | Used by |
| --- | --- | --- |
| Authored timeline | Items as saved. A nested clip is one block. | Editing, undo, revisions, `cut show`, the timeline lanes |
| Program | The media inside every block, at the parent’s times, with trims and fades of each level combined | Monitor, native player, captions, export |

[Nesting](../src-tauri/src/nesting.rs) computes the program on read and never saves it. Media directly on the timeline keeps its own ID in the program. Pieces of a nested clip get an ID that starts with the block’s ID, so selection and drag previews can find their owner. A1 and A2 inside a child can overlap, so the program can carry more than two voices. The native mix and the WebView player accept any number.

An untrimmed block has `toEnd: true` and lasts as long as its child. When the child changes length, reading the parent moves the block’s end and everything after it. The new times reach the parent’s file with its next real edit. The revision continues to describe the saved file, so opening a film writes nothing. A block whose child became empty keeps its place.

A missing or unreadable child appears in the program’s `problems`. Playback leaves a gap and export stops with the same message.

Grouping makes a new clip from whole clips or from selected timeline items. Ungrouping puts the parts back at the same times. Both hold the document lock across every file they touch. A released group goes to `.mitty/trash/` when it holds only a timeline, and stays in the project otherwise.

### Image tags

Image tags belong to the individual asset on the [board](../src-tauri/src/worker/board.rs). An absent map on older projects means the image is untagged. Keep tag changes independent of placement, notes, reference approval and the episode assignments of a location. The desktop submits the expected and proposed tag maps together so a stale drawer cannot overwrite a newer edit. The CLI can change a single key. Both paths share the Rust validation and storage rules.

### Ideas

The [Ideas document](../src-tauri/src/ideas.rs) belongs to one project. A new project returns an empty Inbox on read. The first edit creates `ideas/boards.json` with a version and an ordered list of Idea Banks. The desktop and CLI share path validation, revision checks and atomic saves under the project edit lock. A missing file on an existing card can still be captioned or moved.

The [session](../src/ideas/session.ts) keeps immutable changes across all Idea Banks, groups typing and serializes saves. Navigation preserves the last idea bank and each camera for the open project. Watcher changes can update a clean session. If local edits exist, the session waits for an explicit choice. Each overwrite checks the observed revision again.

The project index provides previews for `ideas/media/`. [useProject](../src/workspace/useProject.ts) splits that media from production assets as snapshots and watcher events arrive. Cards share project-relative paths. Deletion changes only the Ideas document. Copying a file to a library entry or a clip’s pool creates a distinct production asset through the usual import flow.

### Storyboards

The [storyboard session](../src/workspace/storyboardSession.ts) binds queued edits to one clip within the open project. Each save uses the revision returned by its predecessor. A watcher read cannot overwrite newer local input. After a write conflict the user can compare both versions and choose which one to keep. A hidden session with unsaved changes survives until those edits have been resolved.

Store the ordered shots in the clip’s optional `storyboard.json`. Keep stable IDs across reorders and check new image assignments against the project index. The [silent preview](../src/storyboard/sequence.ts) computes shot starts and total duration from integer milliseconds. It does not create clips, enter cut history or start a media player.

[Storyboard history](../src/storyboard/history.ts) shares immutable shot data across up to 100 steps per clip. Restoring a step uses the latest acknowledged file revision. A changed disk revision invalidates the former stack. Under the document lock Rust remembers displaced frame assignments so a history save can restore an offline image to the same shot and frame. Preparing that image for generation still requires the usual eligibility checks.

The [episode order history](../src-tauri/src/cut_history/orders.rs) checks the ordered list of clips and the identity of its order file before stepping. It shares the document lock with cut editing and never rewrites a clip’s cut.

Array order determines playback and connecting arrows. Optional coordinates position panels independently on the canvas. A second frame appears at the midpoint of the same shot. Store drawing samples as normalized coordinates within the actual image. Keep the [SVG geometry](../src/storyboard/ink.ts) and [temporary reference renderer](../src-tauri/src/storyboard/reference.rs) aligned on width, caps and arrow direction. Rust checks the saved revision, source eligibility and source contents before returning a temporary PNG outside the project. Leave all model handoffs to the user.

### Reusing an editable cut

The Rust [cut history](../src-tauri/src/cut_history.rs) shares immutable parsed cuts within one open project. A warm read checks file identity and hashes the file contents so a change with the same length and timestamp still invalidates the cached copy. The editor checks the file again before replacing it and publishes the result after the write succeeds. Evicting a parsed cut preserves its session history. Undo stores the bytes needed to reconstruct the previous YAML, which can include comments and unknown fields.

The cache holds up to 32 cuts and budgets 8 MiB for their YAML buffers. A single larger cut can stay resident. Parsed objects, history and monitor data use additional memory. An episode scan can read further clips without evicting the working set. Each changed edit still writes the complete YAML file atomically. A small undo can restore clips directly after verifying the resulting revision. Larger changes can require a full parse.

An edit candidate copies the list of clip handles. It shares untouched clip data, top-level extension fields and authored subtitles with the previous snapshot. The first write after reading external YAML uses the full serializer. For subsequent small changes, the [cut writer](../src-tauri/src/manifest.rs) checks that each old clip still serializes to the bytes at its saved offsets. It encodes replacements and copies unchanged ranges into the next document. A missing offset, changed structure or incompatible range falls back to a full serialization. The canonical revision still covers the entire authored cut.

Three questions need separate answers.

| Question | Check |
| --- | --- |
| Can this session reuse a parsed file and its history? | Compare the on-disk file identity and content hash. |
| Is an edit based on the current authored cut? | Compare the cut revision supplied with the edit. |
| Can the desktop apply this update to the view it holds? | Match the project, episode, target and monitor snapshot. A sidecar, history or native playback change can affect that view even when the authored revision stays the same. |

The [desktop monitor](../src-tauri/src/desktop/cut_sync.rs) keeps one derived view per project. For a small edit with stable clip identities it sends changed clips, affected playback intervals, gain envelopes and caption changes. Splice indices refer to the previous arrays. A change to clip order, composition or authored subtitles can require a full view. If the base no longer matches, fetch a fresh view without replaying a write. Discard replies for a view the user has left.

The [CLI reply](../src-tauri/src/cli/reply.rs) serializes the shared cut directly to the output stream. A connected client can forward the JSON without building a second tree of clips. CLI callers still receive a complete cut.

## Playback boundary

Rust computes [visible intervals per track](../src-tauri/crates/mitty-timeline/src/playback.rs) for the monitor, sidecar captions and export. Edits keep clips on one track apart. [Lanes](../src-tauri/crates/mitty-timeline/src/lanes.rs) finds the nearest free place for moved and added clips and the room beside an edge. Cuts saved by earlier versions or edited by hand can still overlap. There, the first clip in document order wins. An interval includes its start and excludes its end. A covered clip can resume later. Keep its original in-point and fade clock when it does.

The desktop receives ordered intervals for V1, A1 and A2. Each entry contains the start, end and clip index in the same cut snapshot. Search those intervals locally during playback. Discard the plan when the cut changes. A temporary drag can change which clip is visible, so its preview must use the tentative positions.

The same Rust module converts V1 opacity and A1/A2 gain into linear envelopes. Each point pairs a time in seconds with a value. V1 stays between zero and one. The volume of a sound clip multiplies its fades, so gain can reach about four at +12 dB. An empty envelope means full intensity. Omit unchanged, full-intensity clips from the saved playback plan. A drag preview explicitly supplies an empty curve when trimming removes the last fade.

The WebView interpolates the points in clip time. Rust clips the curve to each audible interval for AVFoundation and supplies absolute times to the mixer. FFmpeg applies the original ramps with a timestamp offset for an interrupted clip. Test the middle of a fade after another clip stops covering it. The intensity should be exactly what it would have been without the interruption.

The desktop loads the Rust subtitle catalog at startup. Rust converts highlight boundaries to UTF-16 offsets for the browser and uses UTF-8 offsets for export. Test both with unspaced CJK, combining marks and emoji. Sample the current highlight and opacity locally using the playback clock.

### Native timeline playback

On macOS, Rust translates eligible cuts into native spans. Each span specifies the destination interval and the source time at its start. Audio spans also carry gain points for the native mix. The monitor draws V1 fades over the picture. Changing only a valid picture fade keeps the current native plan, player and clock. Changing an audio fade must update the mix. Resolve indexed source identities inside the project that registered the plan. The frontend must never be able to supply a file path for native playback.

The [macOS player](../src-tauri/native/MittyPlayer.m) adapts the plan to Apple's [AVMutableComposition](https://developer.apple.com/documentation/avfoundation/avmutablecomposition), [AVAudioMix](https://developer.apple.com/documentation/avfoundation/avaudiomix) and [AVPlayerLayer](https://developer.apple.com/documentation/avfoundation/avplayerlayer). One player owns picture and sound. The native view sits behind the monitor and the web interface draws subtitles, picture fades and controls above it. No decoded frame crosses the JavaScript bridge.

The [native playback bridge](../src-tauri/src/native_playback.rs) tracks pending and installed sessions separately. Match the runtime and session before applying transport or shutdown. Check ownership again on the main thread so a delayed open or close cannot displace another project's player. Page reload and window destruction invalidate the whole player. Scope seeks to a sequence number, sample the clock at a bounded rate and keep UI animation local.

After a paused seek settles for 100 ms, a ready, stationary player can [prepare playback](https://developer.apple.com/documentation/avfoundation/avplayer/preroll%28atrate%3Acompletionhandler%3A%29). Cancel pending preparation on the next transport action or session close. Playback never waits for a warmup callback.

### Compatibility and export

For cuts with image layers, overlays or custom placement, keep the interactive WebView compositor. When audio is available, pass only the A1 and A2 intervals to the native player. The muted visual layers follow the native clock. This mode needs no native video surface or transparent opening in the editor.

The [layer scene](../src/layerScene.ts) describes the fitted rectangles for the picture and its handles. The [WebGL2 compositor](../src/layerGpu.ts) draws the layers in Rust's back-to-front order. A texture holds the last decoded frame for one active source. Refresh video textures on [decoded frame callbacks](https://developer.mozilla.org/en-US/docs/Web/API/HTMLVideoElement/requestVideoFrameCallback) and release textures when their sources leave the scene. A placement change can redraw the cached texture. Apply picture opacity to the finished stack, including transparent overlays.

The [picture component](../src/components/LayerPicture.tsx) can prepare one extra muted, paused original for the next visible interval. The decoder key includes source revision and the mapping from timeline time to source time. Reuse the existing decoder across continuous splits. A different in-point can require a separate decoder even for the same file. Keep the ordinary layer elements available if GPU initialization, upload or context recovery fails.

Use the [WebView transport](../src/cutPlayback.ts) on other platforms, for unsupported cuts or when native playback fails. Preserve the playhead and prevent simultaneous audio output. Keep source previews independent of the cut. The [source monitor](../src/components/SourceMonitor.tsx) covers the monitor frame with its own media clock. It reads another clip with `preview_cut`, which skips the snapshot cache and the native plan registry, so the open timeline keeps both. Rust continues to coordinate FFmpeg exports for every playback mode.

Use a silent test cut with two distinct video sources, a continuous split, a gap on A1 and a voice track spanning the gap. Check playback, seeks, pause, resume and teardown. Compare source resolution, clock progress, subtitle placement and output across the same edits.

### Repeated subtitle sources

When several shots use one video, the [subtitle reader](../src-tauri/src/subtitles.rs) builds one interval index for its sidecar during the projection. Each visible V1 or independent A2 interval queries the source cues it overlaps. A long cue can start before that interval and continue through it. Keep each valid cue's original ordinal in its ID and use file order to break ties after clipping. The next projection reads the current sidecar again.

The [language rules](../src-tauri/src/subtitles/languages.rs) resolve each code independently. A cut with only a label or translated cues uses `inherit` so the original keeps following source intervals. A parent projects each child window by language. `subtitle-presets.json` stores only named, ordered language keys at the project root. The monitor samples the selected indices locally. A [batch export](../src-tauri/src/media/versions.rs) resolves all requested languages once, stages results in the destination directory and publishes after the last render.

The [speech timing command](../src-tauri/src/speech.rs) runs local Whisper on one original take at a time. It matches recognized text monotonically to approved phrases, trims long quiet boundaries and returns a proposal. A separate revision-checked SRT save changes the source. The model is released after recognition. No playback or export path invokes the recognizer.

### Waveform memory

The [waveform reader](../src-tauri/src/media/waveform.rs) drains mono samples from FFmpeg in 16 KiB chunks. It retains at most 256 peak values per bar, or 48 KiB of peaks for the standard 48 bars. When the buffer fills, each adjacent pair becomes one peak covering twice the time. The actual sample count determines the final boundaries. A transient near a boundary can fall into the adjacent bar on a long recording. Media cards use these peaks, and the timeline shows them until finer levels arrive. Playback and export read the original audio.

A1 and A2 ask the worker for finer levels when a clip first comes into view. The same reader stores one peak and one RMS byte for every 1/160 second, and halves that rate whenever a source would pass 524,288 pairs. A file therefore stays within about 1 MiB. `.mitty/cache/audio/` keys it by asset ID, modification time and size, so a changed source is read again. The bytes travel in their own binary reply and never enter a cut snapshot.

The [timeline waveform](../src/components/ClipWaveform.tsx) keeps up to 16 MiB of levels and draws only the visible part of a clip on a canvas. It applies the same linear gain as the mix, including the clip’s [volume](../src/volume.ts). The [WebView mix](../src/audioGain.ts) needs a Web Audio gain node above the original level because a media element stops at one. [Fade handles](../src/fadeDrag.ts) and the volume line change only this drawing until the pointer is released, so the native player is neither rebuilt nor moved during the drag.

### Shots inside a source

The [shot finder](../src-tauri/src/media/shots.rs) streams 48×27 pictures from FFmpeg and holds eight at a time. Each picture is reduced to a color histogram and a 6×4 layout. A cut needs every one of the four frames after it to differ from every one of the four before it, by more than either side changes on its own. A flash or a pillar crossing the lens fails that test because the old picture returns. The threshold comes from animated and live-action takes, where real cuts scored 0.15 or more and everything else 0.07 or less.

Frame numbers become times through the exact rate fraction and round up to a microsecond, so a cut never starts on the last frame of the shot before it. Timeline times and FFmpeg trims use the same microsecond grid. A coarser grid would flash a neighboring frame once the pieces are moved apart.

`.mitty/cache/thumbs/` keeps the cuts and a strip with one picture per shot, keyed by asset ID, modification time and size. One source is read at a time. Only clips and source rows in view ask for theirs, and decoding uses four threads to leave room for playback.

## Verify a change

Run these checks from the repository root after [setup](../README.md#quick-start).

```sh
cargo test --locked --manifest-path src-tauri/Cargo.toml -p mitty-timeline
pnpm build
node --test scripts/*.test.mjs
cargo test --locked --workspace --manifest-path src-tauri/Cargo.toml
pnpm test:desktop
```

Add edge cases beside the Rust rule. Test interaction and stale responses at the desktop boundary. Use a disposable project for CLI and desktop comparisons. Check saved cut data, undo behavior and exported output in addition to the preview. Keep tests away from a filmmaker's active project.

To isolate the cost of encoding changed clips, run the release benchmark below. It alternates the full and incremental writers on the same resident cut, with an older snapshot held by a reader. Both paths include the file replacement and history update. The measurements exclude CLI startup, IPC and drawing.

```sh
cargo test --locked --release --manifest-path src-tauri/Cargo.toml --lib compare_resident_fade_writers -- --ignored --nocapture
```

For a repeatable memory check, use 2,000 linked V1/A1 pairs and 1,000 authored cues. Open the project on Draft in a fresh desktop session. Run 120 connected `cut show` calls, then start a fresh session and alternate 120 fade edits on one clip. Record median command latency including process startup and JSON output. Sample the desktop process at the same iteration in each build. On macOS measure physical footprint separately from RSS. Repeat with Cut visible and wait for the displayed opacity to change after each edit. Report the WebContent process separately. The Rust test `large_cut_edit_payloads_and_watcher_echo_stay_small` checks serialized update size independently of rendering time.
