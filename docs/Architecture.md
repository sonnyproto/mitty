# Mitty engine architecture

**Rust decides what an edit means. React decides how the filmmaker interacts with it.** A command from the timeline, the CLI or an agent should produce the same cut given the same inputs. The engine must be usable with the desktop window closed.

## Where a change belongs

| Question | Owner |
| --- | --- |
| Where did the pointer land on a scrolled, zoomed track? | React translates pixels into timeline seconds and captures the gesture. |
| How far can a clip move or trim? Which fades survive? | The [timeline crate](../src-tauri/crates/mitty-timeline/) owns timing constraints. The [edit module](../src-tauri/src/edit.rs) selects linked clips and applies the operation. |
| Which object owns the result? | The [project](../src-tauri/src/project.rs) resolves the target. Each editable cut has its own [history](../src-tauri/src/cut_history.rs). |
| Which stills and directions form a shot plan? | The [storyboard](../src-tauri/src/storyboard.rs) validates and saves each act’s ordered shots independently of its cut. |
| Which shots and captions belong to an act? | [Episode assembly](../src-tauri/src/sequence.rs) reads each act in order and computes its contribution to the episode. |
| Where does a layer appear? | The [composition](../src-tauri/src/layers.rs) resolves placement and order. The desktop maps the result onto its viewport. |
| How should a caption look? | [Subtitle rules](../src-tauri/src/subtitles.rs) define the style. The desktop overlay and [export renderer](../src-tauri/src/media/subtitle_render.rs) each draw at their target resolution. |

Keep an object's data and the operations that protect it together. In Rust, use values, methods and focused modules. Extract a crate when it provides a useful dependency boundary or can be tested on its own. Keep file access, Tauri handles and window state outside pure timing code.

## Project sessions and UI state

The [desktop entry point](../src-tauri/src/lib.rs) registers commands and connects the application lifecycle. The [desktop session](../src-tauri/src/desktop/mod.rs) serializes project transitions. Opening a project and rebuilding its index share the same startup path. Acquire the project's editor lease before discarding an index. A normal refresh keeps the runtime and its undo history alive.

Keep command adapters grouped by responsibility in [desktop](../src-tauri/src/desktop/). Both the desktop and the CLI resolve the current episode through the [project runtime](../src-tauri/src/project.rs). For a write, validate the current folder layout while holding the document lock. After asynchronous work, check the identity of the session that requested it. Closing and reopening the same path creates a different session.

[ProjectRuntime](../src-tauri/src/worker.rs) owns the editor lease and the lifetime of its workers. The [board](../src-tauri/src/worker/board.rs) keeps its revision and data under one lock. [Scanning](../src-tauri/src/worker/scan.rs) discovers assets, [media jobs](../src-tauri/src/worker/processing.rs) manage processing and duration probes, and [file events](../src-tauri/src/worker/watch.rs) keep the index current. Route moves and renames through the [relocation code](../src-tauri/src/worker/relocate.rs) so paths and metadata change together.

The [React workspace](../src/workspace/) owns the current snapshot and project subscriptions. Navigation within the project should keep those subscriptions alive. An incoming watcher event can introduce a new asset. A delayed response to a local edit can only patch fields on an existing asset in the same session. Keep these two operations distinct.

Shared sidebar editing behavior lives in [InlineNameField](../src/components/InlineNameField.tsx). Each owner still decides how a displayed name maps to a stored folder or file. Keep the shared CSS entry point in [styles.css](../src/styles.css) and component rules in [styles](../src/styles/). Preserve import order when moving a rule that overrides an earlier declaration.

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

An act owns its clips, links, layer placements and authored captions. An episode owns act order. Reordering acts must leave each act file intact. Compute offsets, visible caption intervals and block summaries together when reading the assembly. Include leading gaps and audio tails. Empty acts remain available for ordering.

Keep derived data out of authored cuts, revision hashes for editable files and undo snapshots. For example, an absent subtitle track follows source sidecars. A saved empty track explicitly suppresses them. Opening the editor must preserve this distinction. Keep existing project layouts and unknown compatible fields readable.

### Storyboards

The [storyboard session](../src/workspace/storyboardSession.ts) binds queued edits to one episode and act within the open project. Each save uses the revision returned by its predecessor. A watcher read cannot overwrite newer local input. After a write conflict the user can compare both versions and choose which one to keep. A hidden session with unsaved changes survives until those edits have been resolved.

Store the ordered shots in the act’s optional `storyboard.json`. Keep stable IDs across reorders and check new image assignments against the project index. The [silent preview](../src/storyboard/sequence.ts) computes shot starts and total duration from integer milliseconds. It does not create clips, enter cut history or start a media player.

Array order determines playback and connecting arrows. Optional coordinates position panels independently on the canvas. A second frame appears at the midpoint of the same shot. Store drawing samples as normalized coordinates within the actual image. Keep the [SVG geometry](../src/storyboard/ink.ts) and [temporary reference renderer](../src-tauri/src/storyboard/reference.rs) aligned on width, caps and arrow direction. Rust checks the saved revision, source eligibility and source contents before returning a temporary PNG outside the project. Leave all model handoffs to the user.

### Reusing an editable cut

The Rust [cut history](../src-tauri/src/cut_history.rs) shares immutable parsed cuts within one open project. A warm read checks file identity and hashes the file contents so a change with the same length and timestamp still invalidates the cached copy. The editor checks the file again before replacing it and publishes the result after the write succeeds. Evicting a parsed cut preserves its session history. Undo stores the bytes needed to reconstruct the previous YAML, which can include comments and unknown fields.

The cache holds up to 32 cuts and budgets 8 MiB for their YAML buffers. A single larger cut can stay resident. Parsed objects, history and monitor data use additional memory. An episode scan can read further acts without evicting the working set. Each changed edit still writes the complete YAML file atomically. A small undo can restore clips directly after verifying the resulting revision. Larger changes can require a full parse.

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

Rust computes [visible intervals per track](../src-tauri/crates/mitty-timeline/src/playback.rs) for the monitor, sidecar captions and export. At an overlap, the first clip in document order wins. An interval includes its start and excludes its end. A covered clip can resume later. Keep its original in-point and fade clock when it does.

The desktop receives ordered intervals for V1, A1 and A2. Each entry contains the start, end and clip index in the same cut snapshot. Search those intervals locally during playback. Discard the plan when the cut changes. A temporary drag can change which clip is visible, so its preview must use the tentative positions.

The same Rust module converts V1 opacity and A1/A2 gain into linear envelopes. Each point pairs a time in seconds with a value from zero to one. An empty envelope means full intensity. Omit unchanged, full-intensity clips from the saved playback plan. A drag preview explicitly supplies an empty curve when trimming removes the last fade.

The WebView interpolates the points in clip time. Rust clips the curve to each audible interval for AVFoundation and supplies absolute times to the mixer. FFmpeg applies the original ramps with a timestamp offset for an interrupted clip. Test the middle of a fade after another clip stops covering it. The intensity should be exactly what it would have been without the interruption.

The desktop loads the Rust subtitle catalog at startup. Rust converts highlight boundaries to UTF-16 offsets for the browser and uses UTF-8 offsets for export. Test both with unspaced CJK, combining marks and emoji. Sample the current highlight and opacity locally using the playback clock.

### Native timeline playback

On macOS, Rust translates eligible cuts into native spans. Each span specifies the destination interval and the source time at its start. Audio spans also carry gain points for the native mix. The monitor draws V1 fades over the picture. Changing only a valid picture fade keeps the current native plan, player and clock. Changing an audio fade must update the mix. Resolve indexed source identities inside the active project. The frontend must never be able to supply a file path for native playback.

The [macOS player](../src-tauri/native/MittyPlayer.m) adapts the plan to Apple's [AVMutableComposition](https://developer.apple.com/documentation/avfoundation/avmutablecomposition), [AVAudioMix](https://developer.apple.com/documentation/avfoundation/avaudiomix) and [AVPlayerLayer](https://developer.apple.com/documentation/avfoundation/avplayerlayer). One player owns picture and sound. The native view sits behind the monitor and the web interface draws subtitles, picture fades and controls above it. No decoded frame crosses the JavaScript bridge.

Scope transport messages to a session and sequence number. Ignore obsolete deliveries after seeks, cut replacement and project close. Sample the shared clock at a bounded rate. Keep UI animation local and never drive the decoder from a render loop. Stop and release the old player before enabling a replacement.

After a paused seek settles for 100 ms, a ready, stationary player can [prepare playback](https://developer.apple.com/documentation/avfoundation/avplayer/preroll%28atrate%3Acompletionhandler%3A%29). Cancel pending preparation on the next transport action or session close. Playback never waits for a warmup callback.

### Compatibility and export

For cuts with image layers, overlays or custom placement, keep the interactive WebView compositor. When audio is available, pass only the A1 and A2 intervals to the native player. The muted visual layers follow the native clock. This mode needs no native video surface or transparent opening in the editor.

The [layer scene](../src/layerScene.ts) describes the fitted rectangles for the picture and its handles. The [WebGL2 compositor](../src/layerGpu.ts) draws the layers in Rust's back-to-front order. A texture holds the last decoded frame for one active source. Refresh video textures on [decoded frame callbacks](https://developer.mozilla.org/en-US/docs/Web/API/HTMLVideoElement/requestVideoFrameCallback) and release textures when their sources leave the scene. A placement change can redraw the cached texture. Apply picture opacity to the finished stack, including transparent overlays.

The [picture component](../src/components/LayerPicture.tsx) can prepare one extra muted, paused original for the next visible interval. The decoder key includes source revision and the mapping from timeline time to source time. Reuse the existing decoder across continuous splits. A different in-point can require a separate decoder even for the same file. Keep the ordinary layer elements available if GPU initialization, upload or context recovery fails.

Use the [WebView transport](../src/cutPlayback.ts) on other platforms, for unsupported cuts or when native playback fails. Preserve the playhead and prevent simultaneous audio output. Keep source previews independent of the cut. Rust continues to coordinate FFmpeg exports for every playback mode.

Use a silent test cut with two distinct video sources, a continuous split, a gap on A1 and a voice track spanning the gap. Check playback, seeks, pause, resume and teardown. Compare source resolution, clock progress, subtitle placement and output across the same edits.

### Repeated subtitle sources

When several shots use one video, the [subtitle reader](../src-tauri/src/subtitles.rs) builds one interval index for its sidecar during the projection. Each visible V1 interval queries the source cues it overlaps. A long cue can start before that interval and continue through it. Keep each valid cue's original ordinal in its ID and use file order to break ties after clipping. The next projection reads the current sidecar again.

### Waveform memory

The [waveform reader](../src-tauri/src/media/waveform.rs) drains mono samples from FFmpeg in 16 KiB chunks. It retains at most 256 peak values per bar, or 48 KiB of peaks for the standard 48 bars. When the buffer fills, each adjacent pair becomes one peak covering twice the time. The actual sample count determines the final boundaries. A transient near a boundary can fall into the adjacent bar on a long recording. Only the thumbnail waveform uses these peaks. Playback and export read the original audio.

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
