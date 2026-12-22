# Mitty engine architecture

**Rust decides what an edit means. React decides how the filmmaker interacts with it.** A command from the timeline, the CLI or an agent should produce the same cut given the same inputs. The engine must be usable with the desktop window closed.

## Where a change belongs

| Question | Owner |
| --- | --- |
| Where did the pointer land on a scrolled, zoomed track? | React translates pixels into timeline seconds and captures the gesture. |
| How far can a clip move or trim? Which fades survive? | The [timeline crate](../src-tauri/crates/mitty-timeline/) owns timing constraints. The [edit module](../src-tauri/src/edit.rs) selects linked clips and applies the operation. |
| Which object owns the result? | The [project](../src-tauri/src/project.rs) resolves the target. Each editable cut has its own [history](../src-tauri/src/cut_history.rs). |
| Which shots and captions belong to an act? | [Episode assembly](../src-tauri/src/sequence.rs) reads each act in order and computes its contribution to the episode. |
| Where does a layer appear? | The [composition](../src-tauri/src/layers.rs) resolves placement and order. The desktop maps the result onto its viewport. |
| How should a caption look? | [Subtitle rules](../src-tauri/src/subtitles.rs) define the style. The desktop overlay and [export renderer](../src-tauri/src/media/subtitle_render.rs) each draw at their target resolution. |

Keep an object's data and the operations that protect it together. In Rust, use values, methods and focused modules. Extract a crate when it provides a useful dependency boundary or can be tested on its own. Keep file access, Tauri handles and window state outside pure timing code.

## Follow a trim from pointer to disk

Suppose a 12-second clip has a four-second fade in and a five-second fade out. Drag its right edge back to six seconds. The left fade stays at four seconds, leaving two seconds for the right fade. A linked audio clip has its own fade values and source limits.

1. The desktop measures displacement from the drag origin and expresses it in seconds. Each preview starts from the same snapshot so rounding errors cannot accumulate.
2. Rust calculates a tentative edit without changing project files or history. Bound the work in flight and keep only the latest pending pointer position.
3. React displays a reply only while it belongs to the current gesture. Cancellation discards the preview. A late reply cannot replace a newer cut.
4. On release, submit the final intent once, even if its preview has yet to arrive. Rust checks the current project and applies the same timing rules. The committed cut becomes the new view. One undo restores the prior edit.

The [CLI](CLI.md) sends the same editing operations through the running project when connected. Headless commands use the same Rust rules. Session undo history only exists while the project is open in the desktop app.

Preview uses indexed source durations. If indexing has not supplied a duration yet, the preview uses the timeline's fallback limit. Committing a trim may probe the source and shorten the result to the actual media boundary. Avoid probing media on pointer movement. Include duration metadata in test fixtures when comparing preview and commit.

## Save decisions and derive views

An act owns its clips, links, layer placements and authored captions. An episode owns act order. Reordering acts must leave each act file intact. Compute offsets, visible caption intervals and block summaries together when reading the assembly. Include leading gaps and audio tails. Empty acts remain available for ordering.

Keep derived data out of authored cuts, revision hashes for editable files and undo snapshots. For example, an absent subtitle track follows source sidecars. A saved empty track explicitly suppresses them. Opening the editor must preserve this distinction. Keep existing project layouts and unknown compatible fields readable.

## Playback boundary

Rust computes [visible intervals per track](../src-tauri/crates/mitty-timeline/src/playback.rs) for the monitor, sidecar captions and export. At an overlap, the first clip in document order wins. An interval includes its start and excludes its end. A covered clip can resume later. Keep its original in-point and fade clock when it does.

The desktop receives ordered intervals for V1, A1 and A2. Each entry contains the start, end and clip index in the same cut snapshot. Search those intervals locally during playback. Discard the plan when the cut changes. A temporary drag can change which clip is visible, so its preview must use the tentative positions.

The desktop loads the Rust subtitle catalog at startup. Rust converts highlight boundaries to UTF-16 offsets for the browser and uses UTF-8 offsets for export. Test both with unspaced CJK, combining marks and emoji. Sample the current highlight and opacity locally using the playback clock.

The desktop currently streams original media through WebView media elements. [Playback](../src/cutPlayback.ts) uses the running audio clock and handles gaps locally. Rust prepares media and coordinates FFmpeg exports. Avoid a Tauri call on each rendered frame, audio sample or animation tick. Send bounded data at edit boundaries and let the presentation layer read it locally.

Native decoding, mixing and GPU composition are future work. Before switching playback backends, compare seek latency, dropped frames, audio underruns, synchronization across cuts and memory use on the same fixtures. Check original resolution and export parity. Keep playback tests silent.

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
